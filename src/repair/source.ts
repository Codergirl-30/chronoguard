import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { compareCodeUnits } from "../temporal/order.js";
import type { Category } from "../temporal/scenario.js";
import { checkedPath, platformEnvironment, REPO_ROOT, resolveNative, runNative, type NativeRunner } from "./native.js";

export const TARGET = { auth: "src/playground/auth.ts", billing: "src/playground/billing.ts", scheduler: "src/playground/scheduler.ts" } as const;
export const CATEGORIES = ["auth", "billing", "scheduler"] as const;
export const validRevision = (value: string) => /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);
export const sha256 = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
export function isCategory(value: unknown): value is Category {
  return typeof value === "string" && (CATEGORIES as readonly string[]).includes(value);
}
export interface SourceSnapshot {
  readonly category: Category; readonly targetFile: typeof TARGET[Category]; readonly revision: string;
  readonly hash: string; readonly source: string;
}
export type ReadSource = (category: Category, revision: string) => Promise<SourceSnapshot>;

const pathspec = ["src", "tests", "quickstart.ts", "tools.ts", "skills.ts", "package.json", "tsconfig.json", "omega.agent.json", "omega.workflow.json", ".github"];
const safeRelative = /^(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+$/;
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const maxFiles = 256;
const maxTrackedBytes = 2 * 1024 * 1024;
const maxTrackedFile = 256 * 1024;

export async function readRegular(path: string, maxBytes: number, mode: string): Promise<Buffer> {
  const stat = await checkedPath(path);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > maxBytes) throw new Error("Unsafe or oversized tracked file.");
  if (process.platform !== "win32" && Boolean(stat.mode & 0o100) !== (mode === "100755")) throw new Error("Tracked source mode changed.");
  const handle = await open(path, "r");
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino || opened.nlink !== 1) throw new Error("Tracked file changed during verification.");
    const bytes = await handle.read({ buffer: Buffer.alloc(maxBytes + 1) });
    if (bytes.bytesRead > maxBytes) throw new Error("Oversized tracked file.");
    return bytes.buffer.subarray(0, bytes.bytesRead);
  } finally { await handle.close(); }
}

function blobId(bytes: Buffer, revision: string): string {
  return createHash(revision.length === 40 ? "sha1" : "sha256").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

/** Raw index/tree/blob verification: no diff drivers, clean filters, hooks or Git network operations. */
export async function verifySource(root: string, git: string, category: Category, revision: string, run: NativeRunner = runNative): Promise<SourceSnapshot> {
  if (!validRevision(revision)) throw new Error("Invalid detection revision.");
  const env = { ...platformEnvironment(), GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
    GIT_TERMINAL_PROMPT: "0", GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1", GIT_OPTIONAL_LOCKS: "0" };
  const query = async (args: string[]) => {
    const result = await run(git, ["--no-optional-locks", "-c", "core.fsmonitor=false", ...args], { cwd: root, env, timeoutMs: 10_000, maxBytes: 128 * 1024 });
    if (result.code !== 0 || result.signal !== null) throw new Error("Local Git verification failed.");
    return decoder.decode(result.stdout);
  };
  const comparePath = (path: string) => process.platform === "win32" ? path.replaceAll("\\", "/").toLowerCase() : path;
  if (comparePath((await query(["rev-parse", "--show-toplevel"])).trim()) !== comparePath(root)) throw new Error("Git checkout root mismatch.");
  const head = () => query(["rev-parse", "--verify", "HEAD^{commit}"]);
  if ((await head()).trim() !== revision) throw new Error("Detection source revision does not match Git HEAD.");
  const treeText = await query(["ls-tree", "-rz", revision, "--", ...pathspec]);
  const indexText = () => query(["ls-files", "--stage", "-z", "--", ...pathspec]);
  const index = await indexText();
  const entries = treeText.split("\0").filter(Boolean);
  if (!entries.length || entries.length > maxFiles) throw new Error("Unexpected tracked source inventory.");
  const expectedIndex: string[] = [];
  let targetBytes: Buffer | undefined;
  let totalBytes = 0;
  for (const entry of entries) {
    const match = /^(100644|100755) blob ([a-f0-9]+)\t(.+)$/.exec(entry);
    if (!match || match[2].length !== revision.length || !safeRelative.test(match[3]) || match[3].split("/").some(part => part === "." || part === ".." || part.toLowerCase() === ".git")) {
      throw new Error("Unsupported path or tracked entry in source scope.");
    }
    const [, mode, oid, relativePath] = match;
    expectedIndex.push(`${mode} ${oid} 0\t${relativePath}`);
    const bytes = await readRegular(join(root, ...relativePath.split("/")), maxTrackedFile, mode);
    totalBytes += bytes.length;
    if (totalBytes > maxTrackedBytes) throw new Error("Tracked source scope exceeds its byte limit.");
    if (blobId(bytes, revision) !== oid) {
      // Accept ordinary Windows checkout line endings only when canonical bytes match the Git blob.
      if (!bytes.includes(13) || blobId(Buffer.from(decoder.decode(bytes).replaceAll("\r\n", "\n")), revision) !== oid) {
        throw new Error("Tracked source differs from the detection revision.");
      }
    }
    if (relativePath === TARGET[category]) targetBytes = bytes;
  }
  if (expectedIndex.sort(compareCodeUnits).join("\0") !== index.split("\0").filter(Boolean).sort(compareCodeUnits).join("\0") ||
      index !== await indexText() || (await head()).trim() !== revision) throw new Error("Tracked index or source revision changed.");
  if (!targetBytes || targetBytes.length > 8192) throw new Error("Expected a bounded tracked synthetic source file.");
  return { category, targetFile: TARGET[category], revision, hash: sha256(targetBytes), source: decoder.decode(targetBytes) };
}

export async function gitSourceReader(path: string): Promise<ReadSource> {
  const git = await resolveNative(path, "git");
  return (category, revision) => verifySource(REPO_ROOT, git, category, revision);
}
