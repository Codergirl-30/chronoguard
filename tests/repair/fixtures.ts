import { readFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { jobIdFor, type JobSpec } from "../../src/orchestration/job.js";
import { RUNTIME_DIRECTORY } from "../../src/orchestration/store.js";
import type { Category } from "../../src/temporal/scenario.js";
import { REPO_ROOT } from "../../src/repair/native.js";
import { type SourceSnapshot, sha256, TARGET } from "../../src/repair/source.js";
import { repairId } from "../../src/repair/store.js";

export const sweep = { seed: 42, from: "2027-01-01", to: "2028-12-31", referenceDate: "2027-07-01", limit: 125 };
export const revision = "1".repeat(40);
export const detectionSpec = (): JobSpec => ({ ...sweep, sourceRevision: randomBytes(20).toString("hex"), batchSize: 20 });
export async function fakeSource(category: Category, revision: string): Promise<SourceSnapshot> {
  const targetFile = TARGET[category];
  const source = await readFile(join(REPO_ROOT, targetFile), "utf8");
  return { category, revision, targetFile, source, hash: sha256(source) };
}

export function parsePrompt(prompt: string): Record<string, string> {
  return JSON.parse(prompt.slice(prompt.indexOf("\n") + 1));
}

/** An admissible but intentionally unproven candidate, never a production fallback. */
export function mockProposal(data: Record<string, string>) {
  const fixedHeader = data.source.slice(0, data.source.indexOf("{", data.source.indexOf("export function")) + 1);
  return { proposalId: data.proposalId, category: data.category, targetFile: data.targetFile, originalSourceSha256: data.originalSourceSha256,
    rootCause: "Synthetic test explanation.", repairExplanation: "This is a mock response for review only.",
    replacementSource: `${fixedHeader}\n  return ${data.category === "auth" ? "false" : "new Date(0)"};\n}\n` };
}

export async function cleanRepair(detectionId: string, spec?: JobSpec) {
  for (const id of [repairId(detectionId), ...(spec ? [jobIdFor(spec)] : [])]) {
    for (const suffix of ["", "-wal", "-shm", "-journal"]) await rm(join(RUNTIME_DIRECTORY, `${id}.sqlite${suffix}`), { force: true });
  }
}
