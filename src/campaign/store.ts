import { workflowRunRecord, type AgentWorkflowCheckpoint, type WorkflowRunCreate, type WorkflowRunRecord } from "@future-agi/omega-core";
import { fingerprint } from "../orchestration/job.js";
import { TIMEZONE_VERSION } from "../orchestration/store.js";
import { CATEGORIES, isCategory } from "../repair/source.js";
import { FAILURE_KINDS, hexId } from "../repair/store.js";
import type { Category } from "../temporal/scenario.js";
import type { inspectVerification } from "../verification/workflow.js";
import { campaignId, eligibility, normalize, partitions, type CampaignConfig, type DetectionHandoff, type RepairAssignment } from "./plan.js";
import { graph, WORKFLOW_ID } from "./workflow.js";

export const MAX_RUNS = 6;
export type Phase = "running" | "interrupted" | "failed" | "completed";
export type RepairHandoff = { assignment: RepairAssignment; status: "completed" | "identity-conflict"; checkpoint: string | null;
  attempts: { category: Category; proposalId: string | null; statuses: string[] }[] };
export type VerificationHandoff = { id: string; repairId: string; checkpoint: string; report: NonNullable<Awaited<ReturnType<typeof inspectVerification>>["report"]> };
export interface Reservation { repairId: string; category: Category; proposalId: string; slot: number; at: string; result: "reserved" | "received" | typeof FAILURE_KINDS[number] }
export interface State {
  config: CampaignConfig; timezoneVersion: string; hashes: Record<Category, string>;
  phase: Phase; owner: number | null; runs: number; startedAt: string; stoppedAt: string | null; reason: string | null;
  planned: boolean; detections: DetectionHandoff[]; assignments: RepairAssignment[] | null;
  repairs: RepairHandoff[]; verificationIntent: { id: string; repairId: string } | null;
  verification: VerificationHandoff | null; reservations: Reservation[];
  recovery: { run: number; at: string; reason: "worker-terminated" | "interrupted" | "failed"; checkpoint: string | null }[];
  reconciled: { kind: "detection" | "repair" | "verification"; id: string; run: number; at: string }[];
}
export interface Snapshot { state: State; checkpoint: AgentWorkflowCheckpoint | null }
const hash = (value: unknown): value is string => typeof value === "string" && hexId.test(value);
const at = (value: string) => typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
export const now = () => new Date().toISOString();
const json = (value: unknown) => JSON.parse(JSON.stringify(value));

export function decode(id: string, record: WorkflowRunRecord): Snapshot {
  try {
    const state = record.metadata?.state as unknown as State;
    const checkpoint = record.run.checkpoints[0] ?? null;
    const workflow = graph(normalize(state.config));
    const done = checkpoint?.completedNodeIds ?? [];
    if (record.id !== id || record.run.id !== id || record.workflowId !== WORKFLOW_ID || campaignId(state.config) !== id ||
        record.run.checkpoints.length > 1 || record.metadata?.checksum !== fingerprint("campaign-state-v1", { state, checkpoint }) ||
        fingerprint("campaign-graph", workflow) !== fingerprint("campaign-graph", record.workflow) ||
        fingerprint("campaign-input", record.input) !== fingerprint("campaign-input", { input: { campaignId: id } }) ||
        !["running", "interrupted", "failed", "completed"].includes(state.phase) ||
        (state.phase === "running" ? !Number.isInteger(state.owner) || state.owner! < 1 || state.owner! > 0x7fff_ffff || state.stoppedAt !== null :
          state.owner !== null || !state.stoppedAt || !at(state.stoppedAt)) ||
        !at(state.startedAt) || record.startedAt !== state.startedAt || !Number.isInteger(state.runs) || state.runs < 1 || state.runs > MAX_RUNS ||
        state.timezoneVersion !== TIMEZONE_VERSION || CATEGORIES.some(key => !hash(state.hashes[key])) ||
        (state.phase === "completed") !== (checkpoint?.phase === "finished") ||
        (checkpoint && checkpoint.phase !== "after_superstep" && checkpoint.phase !== "finished") ||
        done.some(node => !workflow.nodes.slice(0, done.length).some(candidate => candidate.id === node)) ||
        new Set(done).size !== done.length ||
        state.planned !== done.includes("plan") || (state.assignments !== null) !== done.includes("consolidate") ||
        state.detections.length !== done.filter(node => /^detect-\d+$/.test(node)).length ||
        state.repairs.length !== (state.config.mode === "offline" ? 0 : (state.assignments ?? []).filter((_, index) => done.includes(`repair-${index}`)).length) ||
        (state.verificationIntent !== null && (!hash(state.verificationIntent.id) || !state.repairs.some(row =>
          row.assignment.id === state.verificationIntent?.repairId && row.attempts.some(attempt =>
            attempt.category === "auth" && attempt.statuses.includes("pending-verification"))))) ||
        (state.verification !== null && (!done.includes("verify") || state.verification.id !== state.verificationIntent?.id ||
          state.verification.repairId !== state.verificationIntent?.repairId)) ||
        (done.includes("verify") && (state.verificationIntent !== null) !== (state.verification !== null))) throw new Error();
    const plan = partitions(state.config);
    for (const [i, row] of state.detections.entries()) {
      if (row.id !== plan[i]?.id || !done.includes(`detect-${i}`) || !hash(row.evidenceHash) || row.coverage.some(value => !hash(value))) throw new Error();
    }
    if (state.assignments && fingerprint("campaign-eligible", state.assignments) !== fingerprint("campaign-eligible", eligibility(state.detections))) throw new Error();
    if (state.repairs.some((row, i) => fingerprint("campaign-assignment", row.assignment) !== fingerprint("campaign-assignment", state.assignments?.[i]))) throw new Error();
    if (state.reservations.length > state.config.requestBudget || state.reservations.some(row => !state.assignments?.some(assignment =>
        assignment.id === row.repairId && assignment.categories.includes(row.category)) || !isCategory(row.category) || !hash(row.proposalId) ||
        (row.slot !== 1 && row.slot !== 2) || !at(row.at) || (row.result !== "reserved" && row.result !== "received" && !FAILURE_KINDS.includes(row.result))) ||
        new Set(state.reservations.map(row => `${row.proposalId}:${row.slot}`)).size !== state.reservations.length ||
        state.recovery.length !== state.runs - 1) throw new Error();
    return { state, checkpoint };
  } catch { throw new Error("Inconsistent or corrupt campaign checkpoint; execution refused."); }
}

export function encode(id: string, { state, checkpoint }: Snapshot, previous?: WorkflowRunRecord, traceId?: string): WorkflowRunCreate {
  const snapshot: AgentWorkflowCheckpoint | null = json(checkpoint);
  const record: WorkflowRunCreate = {
    workflow: graph(state.config), input: { input: { campaignId: id } },
    metadata: json({ state, checksum: fingerprint("campaign-state-v1", { state, checkpoint: snapshot }) }),
    ...(previous ? { createdAt: previous.createdAt } : {}),
    run: { id, workflowId: WORKFLOW_ID, traceId: traceId ?? previous?.traceId ?? id, startedAt: state.startedAt,
      endedAt: state.stoppedAt ?? snapshot?.createdAt ?? state.startedAt, status: state.phase === "completed" ? "succeeded" : state.phase === "failed" ? "failed" : "waiting",
      steps: [], checkpoints: snapshot ? [snapshot] : [], supersteps: (snapshot?.superstep ?? -1) + 1,
      output: state.phase === "completed" ? { campaignId: id } : null }
  };
  decode(id, workflowRunRecord(record));
  return record;
}
