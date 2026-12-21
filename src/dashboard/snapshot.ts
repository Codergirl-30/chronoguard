import { lstatSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import type { WorkflowRunRecord } from "@future-agi/omega-core";
import { RUNTIME_DIRECTORY } from "../orchestration/store.js";
import { checkedPath } from "../repair/native.js";

const maxBytes = 32 * 1024 * 1024;
export const idPattern = /^[a-f0-9]{64}$/;
export class Unavailable extends Error {}
export class MissingSnapshot extends Unavailable {}
function offline(file: string) {
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    if (lstatSync(file + suffix, { throwIfNoEntry: false })) throw new Unavailable("Snapshot busy or unclean; close the worker before reviewing.");
  }
}

/** Reads only a closed, rollback-clean database. Immutable mode never creates SQLite sidecars. */
export async function snapshot(id: string, directory = RUNTIME_DIRECTORY): Promise<WorkflowRunRecord> {
  if (!idPattern.test(id)) throw new Error("Invalid job ID.");
  const file = join(directory, `${id}.sqlite`);
  const info = await checkedPath(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") throw new MissingSnapshot("No saved record for this selection.");
    throw error;
  });
  if (!info.isFile() || info.nlink !== 1 || info.size > maxBytes) throw new Error("Unsafe or oversized snapshot.");
  offline(file);
  const url = pathToFileURL(file);
  url.searchParams.set("immutable", "1");
  const db = new DatabaseSync(url, { readOnly: true, enableDoubleQuotedStringLiterals: false, allowExtension: false });
  let raw: unknown;
  try {
    db.exec("PRAGMA trusted_schema = OFF");
    const table = db.prepare("SELECT type FROM sqlite_schema WHERE name = 'omega_workflow_runs'").get();
    if (table?.type !== "table") throw new Error("Unexpected database schema.");
    raw = db.prepare("SELECT payload_json FROM omega_workflow_runs WHERE id = ? AND length(CAST(payload_json AS BLOB)) <= ?").get(id, maxBytes)?.payload_json;
  } finally { db.close(); }
  offline(file);
  const after = lstatSync(file);
  if (after.ino !== info.ino || after.dev !== info.dev || after.size !== info.size || after.mtimeMs !== info.mtimeMs || after.ctimeMs !== info.ctimeMs) {
    throw new Unavailable("Snapshot changed during reading; refresh after the worker stops.");
  }
  if (typeof raw !== "string") throw new Error("Missing or oversized record.");
  return JSON.parse(raw) as WorkflowRunRecord;
}
