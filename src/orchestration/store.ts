import { lstat, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SqliteWorkflowRunStore, workflowRunRecord, type AgentWorkflowCheckpoint, type JsonObject,
  type WorkflowRunCreate, type WorkflowRunRecord } from "@future-agi/omega-core";
import { aggregateBatches, batchIdFor, fingerprint, jobIdFor, JOB_VERSION, reportReference, type JobState } from "./job.js";
import { batchNodeId, buildWorkflow, WORKFLOW_ID } from "./workflow.js";

export const RUNTIME_DIRECTORY = resolve(fileURLToPath(new URL("../../.chronoguard-runtime/", import.meta.url)));
const hashPattern = /^[a-f0-9]{64}$/;
export const TIMEZONE_VERSION = `${process.versions.icu ?? "unknown"}/${process.versions.tz ?? "unknown"}`;

function invalid(): never {
  throw new Error("Inconsistent or corrupt ChronoGuard job state; execution refused.");
}

async function statIfPresent(path: string) {
  try { return await lstat(path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return undefined;
  }
}

export async function openJobStore(id: string, create: boolean): Promise<SqliteWorkflowRunStore> {
  if (!hashPattern.test(id)) throw new RangeError("Job ID must be 64 lowercase hexadecimal digits.");
  let root = await statIfPresent(RUNTIME_DIRECTORY);
  if (!root && create) {
    await mkdir(RUNTIME_DIRECTORY, { recursive: true, mode: 0o700 });
    root = await statIfPresent(RUNTIME_DIRECTORY);
  }
  if (!root) throw new Error("Unknown job ID.");
  if (!root.isDirectory() || root.isSymbolicLink()) throw new Error("Unsafe ChronoGuard runtime directory.");
  const path = join(RUNTIME_DIRECTORY, `${id}.sqlite`);
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    const entry = await statIfPresent(path + suffix);
    if (!entry && suffix === "" && !create) throw new Error("Unknown job ID.");
    if (entry && (!entry.isFile() || entry.isSymbolicLink() || entry.nlink !== 1)) {
      throw new Error("Unsafe ChronoGuard runtime file.");
    }
  }
  return SqliteWorkflowRunStore.open(path, { timeoutMs: 3_000 });
}

/** Local PID liveness only: never send a signal that can change another process. */
export function ownerAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) {
    // Permission failures or PID reuse are fail-closed; only ESRCH proves absence.
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

export function packRecord(id: string, state: JobState, checkpoint: AgentWorkflowCheckpoint | null,
  previous?: WorkflowRunRecord, traceId?: string): WorkflowRunCreate {
  // Normalize to the same wire representation SQLite writes before taking the integrity digest.
  const snapshot: AgentWorkflowCheckpoint | null = JSON.parse(JSON.stringify(checkpoint));
  const metadata: JsonObject = JSON.parse(JSON.stringify({
    version: JOB_VERSION, state, integrity: fingerprint("snapshot", { id, state, checkpoint: snapshot })
  }));
  const at = snapshot?.createdAt ?? previous?.startedAt ?? new Date().toISOString();
  const record: WorkflowRunCreate = {
    workflow: buildWorkflow(state.spec), input: { input: { jobId: id } }, metadata,
    ...(previous ? { createdAt: previous.createdAt } : {}),
    run: {
      id, workflowId: WORKFLOW_ID, traceId: traceId ?? previous?.traceId ?? id,
      status: state.status === "completed" ? "succeeded" : state.status === "failed" ? "failed" : "waiting",
      startedAt: previous?.startedAt ?? at, endedAt: at,
      supersteps: snapshot ? snapshot.superstep + 1 : 0,
      output: snapshot?.phase === "finished" && state.report ? reportReference(id, state.report) : null,
      // SDK resume reads prior step history from the checkpoint's own state by default.
      steps: [], checkpoints: snapshot ? [snapshot] : []
    }
  };
  // Refuse an inconsistent replacement before the transaction overwrites the last good record.
  unpackRecord(id, workflowRunRecord(record));
  return record;
}

export function unpackRecord(id: string, record: WorkflowRunRecord): { state: JobState; checkpoint: AgentWorkflowCheckpoint | null } {
  const checkpoint = record.run.checkpoints[0] ?? null;
  const state = record.metadata?.state as unknown as JobState;
  try {
    if (record.id !== id || record.run.id !== id || record.workflowId !== WORKFLOW_ID ||
        record.run.checkpoints.length > 1 || record.metadata?.version !== JOB_VERSION || !state ||
        record.metadata.integrity !== fingerprint("snapshot", { id, state, checkpoint }) ||
        jobIdFor(state.spec) !== id ||
        fingerprint("graph", record.workflow) !== fingerprint("graph", buildWorkflow(state.spec)) ||
        fingerprint("input", record.input) !== fingerprint("input", { input: { jobId: id } })) invalid();
    if (!["running", "interrupted", "failed", "completed"].includes(state.status) ||
        !Number.isInteger(state.attempts) || state.attempts < 1 ||
        (state.status === "running" ? !Number.isInteger(state.ownerPid) || state.ownerPid! < 1 || state.ownerPid! > 0x7fff_ffff : state.ownerPid !== null) ||
        (state.status === "completed") !== (checkpoint?.phase === "finished") ||
        (checkpoint && checkpoint.phase !== "after_superstep" && checkpoint.phase !== "finished")) invalid();
    const completed = checkpoint?.completedNodeIds ?? [];
    if (Boolean(state.plan) !== completed.includes("generate") || Boolean(state.report) !== completed.includes("persist")) invalid();
    if (state.plan && (!Number.isInteger(state.plan.count) || state.plan.count < 1 || state.plan.count > state.spec.limit ||
        !hashPattern.test(state.plan.fingerprint))) invalid();
    const seen = new Set<string>();
    for (const [index, batch] of state.batches.entries()) {
      const remaining = (state.plan?.count ?? 0) - index * state.spec.batchSize;
      if (remaining <= 0 || batch.index !== index || !completed.includes(batchNodeId(index)) ||
          batch.id !== batchIdFor(id, index, batch.scenarioIds) || batch.scenarioIds.length !== Math.min(remaining, state.spec.batchSize) ||
          batch.report.summary.totalScenarios !== batch.scenarioIds.length) invalid();
      for (const scenarioId of batch.scenarioIds) {
        if (!hashPattern.test(scenarioId) || seen.has(scenarioId)) invalid();
        seen.add(scenarioId);
      }
    }
    if (completed.filter(node => /^batch-\d+$/.test(node)).length !== state.batches.length) invalid();
    if (state.report && (seen.size !== state.plan?.count ||
        fingerprint("report", state.report) !== fingerprint("report", aggregateBatches(state.batches)))) invalid();
    if (checkpoint?.phase === "finished" && (!state.report || !completed.includes("report") ||
        fingerprint("output", record.run.output) !== fingerprint("output", reportReference(id, state.report)))) invalid();
    return { state, checkpoint };
  } catch {
    return invalid();
  }
}
