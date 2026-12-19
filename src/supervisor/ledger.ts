import { workflowRunRecord, type AgentWorkflow, type WorkflowRunRecord } from "@future-agi/omega-core";
import { fingerprint } from "../orchestration/job.js";
import { openJobStore, ownerAlive } from "../orchestration/store.js";
import type { Job } from "./jobs.js";

export const RETRY_LIMIT = 3;
export const backoffMs = (attempt: number) => 250 * 2 ** (attempt - 1);
export const ledgerId = (job: Job) => fingerprint("supervisor-ledger-v1", job);
const graph: AgentWorkflow = { id: "chronoguard-supervisor-accounting", name: "Recovery accounting only", entryNodeIds: ["ledger"],
  outputNodeId: "ledger", nodes: [{ id: "ledger", kind: "output" }], edges: [] };
interface Ledger { attempts: number; owner: number | null; notBefore: number; uncertain: boolean }
const empty: Ledger = { attempts: 0, owner: null, notBefore: 0, uncertain: false };

export function readRecoveryLedger(record: WorkflowRunRecord | undefined, job: Job): Ledger {
  if (!record) return empty;
  const state = record.metadata?.state as unknown as Ledger;
  const id = ledgerId(job);
  if (record.id !== id || record.run.id !== id || record.workflowId !== graph.id || record.metadata?.version !== 1 || !state ||
      !Number.isInteger(state.attempts) || state.attempts < 1 || state.attempts > RETRY_LIMIT ||
      !Number.isSafeInteger(state.notBefore) || state.notBefore < 0 || typeof state.uncertain !== "boolean" ||
      (state.owner !== null && (!Number.isInteger(state.owner) || state.owner < 1 || state.owner > 0x7fff_ffff)) ||
      fingerprint("supervisor-accounting", { job, state }) !== record.metadata.checksum) throw new Error("Damaged recovery accounting.");
  return state;
}
function write(job: Job, state: Ledger, previous?: WorkflowRunRecord) {
  const id = ledgerId(job), time = new Date().toISOString();
  return workflowRunRecord({ workflow: graph, input: { input: { ...job } }, ...(previous ? { createdAt: previous.createdAt } : {}),
    metadata: { version: 1, state: { ...state }, checksum: fingerprint("supervisor-accounting", { job, state }) },
    run: { id, traceId: id, workflowId: graph.id, startedAt: previous?.startedAt ?? time, endedAt: time,
      status: "waiting", supersteps: 0, output: null, steps: [], checkpoints: [] } });
}

type Claim = { kind: "reserved" | "busy" | "exhausted" | "wait" | "uncertain"; attempts: number; delay: number };
export async function reserve(job: Job): Promise<Claim> {
  const id = ledgerId(job);
  const store = await openJobStore(id, true);
  try {
    let result: Claim | undefined;
    await store.saveIf(id, previous => {
      const state = readRecoveryLedger(previous, job);
      const now = Date.now();
      const delay = state.notBefore - now;
      if (delay > backoffMs(RETRY_LIMIT)) throw new Error("Recovery clock moved backwards.");
      if (state.uncertain) result = { kind: "uncertain", attempts: state.attempts, delay: 0 };
      else if (state.owner !== null && ownerAlive(state.owner)) result = { kind: "busy", attempts: state.attempts, delay: 0 };
      else if (state.attempts >= RETRY_LIMIT) result = { kind: "exhausted", attempts: state.attempts, delay: 0 };
      else if (delay > 0) result = { kind: "wait", attempts: state.attempts, delay };
      else {
        const attempts = state.attempts + 1;
        result = { kind: "reserved", attempts, delay: 0 };
        return write(job, { attempts, owner: process.pid, notBefore: now + backoffMs(attempts), uncertain: false }, previous);
      }
      return undefined;
    });
    if (!result) throw new Error("Recovery reservation unavailable.");
    return result;
  } finally { store.close(); }
}

export async function release(job: Job, attempt: number, uncertain = false): Promise<void> {
  const id = ledgerId(job);
  const store = await openJobStore(id, false);
  try {
    const written = await store.saveIf(id, previous => {
      const state = readRecoveryLedger(previous, job);
      if (state.owner !== process.pid || state.attempts !== attempt) throw new Error("Recovery reservation lost.");
      return write(job, { ...state, owner: null, notBefore: Date.now() + backoffMs(attempt), uncertain }, previous);
    });
    if (!written) throw new Error("Recovery reservation release failed.");
  } finally { store.close(); }
}
