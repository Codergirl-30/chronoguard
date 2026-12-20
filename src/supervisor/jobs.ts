import { openJobStore, ownerAlive, unpackRecord } from "../orchestration/store.js";
import { MAX_ATTEMPTS } from "../orchestration/job.js";
import { offlineRepairBlocked } from "../repair/service.js";
import { isWatchOwnedRepair } from "../repair/live-admission.js";
import { MAX_RUNS, readRecord } from "../repair/store.js";
import { inspectVerification } from "../verification/workflow.js";

export const KINDS = ["detection", "repair", "verification"] as const;
export type Kind = typeof KINDS[number];
export interface Job { readonly kind: Kind; readonly id: string }
export const validId = /^[a-f0-9]{64}$/;
export type Disposition = "eligible" | "active" | "completed" | "permanent-failure" | "damaged-or-unavailable" | "offline-blocked" | "workflow-exhausted";
export interface Observation { disposition: Disposition; runs: number | null; progress: number | null; checkpoint: string | null }
const empty = (disposition: Disposition): Observation => ({ disposition, runs: null, progress: null, checkpoint: null });
const safeCheckpoint = (value: string | undefined) => value && /^[a-zA-Z0-9_-]{1,100}$/.test(value) ? value : null;
function classify(phase: string, runs: number, limit: number, blocked = false): Disposition {
  if (phase === "running") return "active";
  if (phase === "completed") return "completed";
  if (phase === "failed") return "permanent-failure";
  if (phase !== "interrupted") return "damaged-or-unavailable";
  return blocked ? "offline-blocked" : runs >= limit ? "workflow-exhausted" : "eligible";
}

export async function observe(job: Job): Promise<Observation> {
  try {
    if (job.kind === "verification") {
      const entry = await inspectVerification(job.id);
      return { disposition: classify(entry.status, entry.runs, 10), runs: entry.runs, progress: entry.receipts.length,
        checkpoint: safeCheckpoint(entry.checkpoint?.id) };
    }
    const store = await openJobStore(job.id, false);
    try {
      const record = await store.get(job.id);
      if (!record) return empty("damaged-or-unavailable");
      if (job.kind === "detection") {
        const { state, checkpoint } = unpackRecord(job.id, record);
        const phase = state.status === "running" && !ownerAlive(state.ownerPid!) ? "interrupted" : state.status;
        return { disposition: classify(phase, state.attempts, MAX_ATTEMPTS), runs: state.attempts, progress: state.batches.length,
          checkpoint: safeCheckpoint(checkpoint?.id) };
      }
      const saved = readRecord(job.id, record);
      const { state, checkpoint } = saved;
      const phase = state.phase === "running" && !ownerAlive(state.owner!) ? "interrupted" : state.phase;
      return { disposition: classify(phase, state.runs, MAX_RUNS, offlineRepairBlocked(saved) || await isWatchOwnedRepair(job.id)), runs: state.runs,
        progress: checkpoint?.completedNodeIds.length ?? 0, checkpoint: safeCheckpoint(checkpoint?.id) };
    } finally { store.close(); }
  } catch { return empty("damaged-or-unavailable"); }
}
