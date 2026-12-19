import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { RUNTIME_DIRECTORY } from "../orchestration/store.js";
import { checkedPath } from "../repair/native.js";
import { readRegular, validRevision } from "../repair/source.js";
import { assess, exactObject, publicIdentity, type Assessment, type Expected } from "./sonar.js";

const maxBytes = 8192;
async function readJson(path: string): Promise<unknown> {
  const bytes = await readRegular(path, maxBytes, "100644");
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}
function pathFor(revision: string, root: string) {
  if (!validRevision(revision)) throw new Error("Full Git revision required.");
  return join(root, `sonar-${revision}.json`);
}

/** Read only a revision-specific local sidecar, never a path or URL supplied by HTTP clients. */
export async function qualityForRevision(revision: string, root = RUNTIME_DIRECTORY): Promise<Assessment> {
  try {
    const saved = exactObject(await readJson(pathFor(revision, root)), ["organization", "projectKey", "evidence"]);
    if (!publicIdentity(saved.organization) || !publicIdentity(saved.projectKey)) throw new Error("Invalid import binding.");
    return assess(saved.evidence, { revision, organization: saved.organization, projectKey: saved.projectKey });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { status: "unavailable", reason: "not-imported" };
    return { status: "malformed", reason: "invalid-evidence" };
  }
}

/** Operator-attested data only. Validate first; publish sanitized fields atomically. */
export async function importEvidence(file: string, expected: Expected, root = RUNTIME_DIRECTORY): Promise<Assessment> {
  const path = pathFor(expected.revision, root);
  if (!publicIdentity(expected.organization) || !publicIdentity(expected.projectKey)) throw new Error("Expected SonarQube project identity required.");
  let data: unknown;
  try { data = await readJson(resolve(file)); }
  catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT" ? { status: "unavailable", reason: "not-imported" } : { status: "malformed", reason: "invalid-evidence" }; }
  const result = assess(data, expected);
  if (result.status !== "available") return result;
  await mkdir(root, { mode: 0o700, recursive: true });
  if (!(await checkedPath(root)).isDirectory()) throw new Error("Unsafe quality evidence storage.");
  const temporary = join(root, `sonar-import-${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, JSON.stringify({ organization: expected.organization, projectKey: expected.projectKey, evidence: result.evidence }) + "\n", { mode: 0o600, flag: "wx" });
    await rename(temporary, path);
  } finally { await rm(temporary, { force: true }); }
  return result;
}
