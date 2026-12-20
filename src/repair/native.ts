import { spawn } from "node:child_process";
import type { Stats } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { basename, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = resolve(fileURLToPath(new URL("../../", import.meta.url)));
export type NativeFailure = "timeout" | "output-limit" | "launch-failed" | "interrupted";
export class NativeError extends Error {
  constructor(readonly kind: NativeFailure) { super(kind); }
}

const comparable = (path: string) => process.platform === "win32" ? path.toLowerCase() : path;

/** Reject symlinks/junctions and canonical aliases at every component. */
export async function checkedPath(path: string): Promise<Stats> {
  if (!isAbsolute(path) || path !== resolve(path) || (process.platform === "win32" && !/^[A-Za-z]:[\\/][^:]*$/.test(path))) {
    throw new Error("Expected a normalized absolute local path.");
  }
  const { root } = parse(path);
  let cursor = root;
  let info = await lstat(cursor);
  for (const part of path.slice(root.length).split(sep).filter(Boolean)) {
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("Unsafe filesystem path.");
    cursor = join(cursor, part);
    info = await lstat(cursor);
    if (info.isSymbolicLink() || comparable(await realpath(cursor)) !== comparable(cursor)) {
      throw new Error("Filesystem aliases and reparse escapes are not allowed.");
    }
  }
  return info;
}

/** Operator-supplied native binary; never search PATH or run shims, batch files or scripts. */
export async function resolveNative(path: string, name: "tirion" | "git"): Promise<string> {
  const expected = process.platform === "win32" ? `${name}.exe` : name;
  if (comparable(basename(path)) !== expected) throw new Error(`Specify the native ${expected} by absolute path.`);
  const info = await checkedPath(path);
  const rel = relative(REPO_ROOT, path);
  if (!info.isFile() || !rel || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`))) {
    throw new Error("Use an installed executable outside the repository.");
  }
  const handle = await open(path, "r");
  try {
    const header = Buffer.alloc(4096);
    const { bytesRead } = await handle.read(header);
    if (process.platform === "win32") {
      const pointer = header.readUInt32LE(0x3c);
      if (header.toString("ascii", 0, 2) !== "MZ" || pointer < 64 || pointer + 4 > bytesRead ||
          header.readUInt32LE(pointer) !== 0x00004550) throw new Error("Expected a native Windows PE executable.");
    } else if (bytesRead < 4 || ![0x7f454c46, 0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe,
      0xcafebabe, 0xbebafeca, 0xcafebabf, 0xbfbafeca].includes(header.readUInt32BE(0))) {
      throw new Error("Expected a native executable, not a script.");
    }
  } finally { await handle.close(); }
  return path;
}

/** Do not forward arbitrary environment variables or environment-backed credentials. */
export function platformEnvironment(): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {};
  for (const key of ["SystemRoot", "WINDIR", "USERPROFILE", "HOME", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "TMPDIR", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME"]) {
    const value = process.env[key];
    if (value !== undefined) result[key] = value;
  }
  return result;
}

export interface NativeResult { readonly code: number | null; readonly signal: NodeJS.Signals | null; readonly stdout: Buffer }
export interface NativeOptions {
  readonly cwd: string; readonly env: NodeJS.ProcessEnv; readonly timeoutMs: number; readonly maxBytes: number; readonly input?: string;
  readonly signal?: AbortSignal;
}
export type NativeRunner = (file: string, args: readonly string[], options: NativeOptions) => Promise<NativeResult>;

/** Bounded binary transport. Diagnostics are discarded and never returned or logged. */
export const runNative: NativeRunner = (file, args, options) => new Promise((resolveResult, reject) => {
  if (options.signal?.aborted) { reject(new NativeError("interrupted")); return; }
  const child = spawn(file, args, { cwd: options.cwd, env: options.env, shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  let failed = false;
  let bytes = 0;
  const chunks: Buffer[] = [];
  const fail = (kind: NativeFailure) => {
    if (failed) return;
    failed = true;
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", abort);
    try { child.kill("SIGKILL"); } catch { /* This does not confirm termination. */ }
    child.stdin.destroy(); child.stdout.destroy(); child.stderr.destroy(); child.unref();
    reject(new NativeError(kind));
  };
  const timer = setTimeout(() => fail("timeout"), options.timeoutMs);
  const abort = () => fail("interrupted");
  options.signal?.addEventListener("abort", abort, { once: true });
  const receive = (chunk: Buffer, retain: boolean) => {
    bytes += chunk.length;
    if (bytes > options.maxBytes) { fail("output-limit"); return; }
    if (retain) chunks.push(chunk);
  };
  child.stdout.on("data", (chunk: Buffer) => receive(chunk, true));
  child.stderr.on("data", (chunk: Buffer) => receive(chunk, false));
  child.on("error", () => fail("launch-failed"));
  child.on("close", (code, signal) => {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", abort);
    if (!failed) resolveResult({ code, signal, stdout: Buffer.concat(chunks) });
  });
  child.stdin.on("error", () => { /* close status decides whether a write failure mattered */ });
  child.stdin.end(options.input);
});
