import { workflowRunRecord, type AgentWorkflowCheckpoint, type JsonObject,
  type WorkflowRunCreate, type WorkflowRunRecord } from "@future-agi/omega-core";
import { fingerprint } from "../orchestration/job.js";
import type { Category } from "../temporal/scenario.js";
import type { Proposal } from "./proposal.js";
import { proposalId, proposalSchema, SOURCE_LIMIT } from "./proposal.js";
import { CATEGORIES, isCategory, TARGET, validRevision } from "./source.js";
import { repairGraph, REPAIR_WORKFLOW, stepId } from "./workflow.js";

export const hexId = /^[a-f0-9]{64}$/;
export const MAX_RUNS = 10;
export const FAILURE_KINDS = ["timeout", "output-limit", "launch-failed", "provider-failed", "malformed-response",
  "unsafe-result", "invalid-proposal", "source-changed", "interrupted", "budget-exhausted", "termination-unconfirmed"] as const;
export type FailureKind = typeof FAILURE_KINDS[number];
export type Attempt = { readonly status: "reserved" } | { readonly status: "rejected"; readonly reason: FailureKind } |
  { readonly status: "pending-verification"; readonly proposal: Proposal };
export type CategoryMap<T> = Readonly<Record<Category, T>>;
export interface Binding { readonly id: string; readonly hash: string }
export interface DetectionBinding { readonly revision: string; readonly evidenceHash: string; readonly categories: readonly Category[] }
export interface RepairState {
  readonly detectionId: string; readonly selection: Category | null; readonly phase: "running" | "interrupted" | "failed" | "completed";
  readonly owner: number | null; readonly runs: number; readonly detection: DetectionBinding | null; readonly selected: readonly Category[];
  readonly bindings: CategoryMap<Binding | null>; readonly attempts: CategoryMap<readonly Attempt[]>;
}
export interface StoredRepair { readonly state: RepairState; readonly checkpoint: AgentWorkflowCheckpoint | null }

export function repairId(detectionId: string): string {
  if (typeof detectionId !== "string" || !hexId.test(detectionId)) throw new Error("Detection ID must be 64 lowercase hexadecimal digits.");
  return fingerprint("repair-job-v1", detectionId);
}

export function startState(detectionId: string, selection: Category | null): RepairState {
  return { detectionId, selection, phase: "running", owner: process.pid, runs: 1, detection: null, selected: [],
    bindings: { auth: null, billing: null, scheduler: null }, attempts: { auth: [], billing: [], scheduler: [] } };
}

export function summary(state: RepairState) {
  const result = { categories: state.selected.length, attempts: 0, pendingVerification: 0, withoutProposal: 0 };
  for (const category of state.selected) {
    result.attempts += state.attempts[category].length;
    if (state.attempts[category].some(item => item.status === "pending-verification")) result.pendingVerification++;
    else result.withoutProposal++;
  }
  return result;
}

export function writeRecord(id: string, state: RepairState, checkpoint: AgentWorkflowCheckpoint | null, previous?: WorkflowRunRecord, traceId?: string): WorkflowRunCreate {
  const snapshot: AgentWorkflowCheckpoint | null = JSON.parse(JSON.stringify(checkpoint));
  const metadata: JsonObject = JSON.parse(JSON.stringify({ version: 1, state, checksum: fingerprint("repair-snapshot-v1", { state, snapshot }) }));
  const at = snapshot?.createdAt ?? previous?.startedAt ?? new Date().toISOString();
  const record: WorkflowRunCreate = { workflow: repairGraph(state.selection), input: { input: { repairId: id } }, metadata,
    ...(previous ? { createdAt: previous.createdAt } : {}), run: {
      id, workflowId: REPAIR_WORKFLOW, traceId: traceId ?? previous?.traceId ?? id,
      status: state.phase === "completed" ? "succeeded" : state.phase === "failed" ? "failed" : "waiting",
      startedAt: previous?.startedAt ?? at, endedAt: at, supersteps: (snapshot?.superstep ?? -1) + 1,
      steps: [], checkpoints: snapshot ? [snapshot] : [], output: state.phase === "completed" ? summary(state) : null
    } };
  readRecord(id, workflowRunRecord(record));
  return record;
}

export function readRecord(id: string, record: WorkflowRunRecord): StoredRepair {
  const fail = (): never => { throw new Error("Inconsistent or corrupt repair state; execution refused."); };
  try {
    const state = record.metadata?.state as unknown as RepairState;
    const snapshot = record.run.checkpoints[0] ?? null;
    if (record.id !== id || record.run.id !== id || record.workflowId !== REPAIR_WORKFLOW || !state || record.metadata?.version !== 1 ||
        record.metadata.checksum !== fingerprint("repair-snapshot-v1", { state, snapshot }) || repairId(state.detectionId) !== id ||
        (state.selection !== null && !isCategory(state.selection)) ||
        fingerprint("repair-graph", record.workflow) !== fingerprint("repair-graph", repairGraph(state.selection)) ||
        fingerprint("repair-input", record.input) !== fingerprint("repair-input", { input: { repairId: id } }) || record.run.checkpoints.length > 1) fail();
    if (!["running", "interrupted", "failed", "completed"].includes(state.phase) ||
        !Number.isInteger(state.runs) || state.runs < 1 || state.runs > MAX_RUNS ||
        (state.phase === "running" ? !Number.isInteger(state.owner) || state.owner! < 1 || state.owner! > 0x7fff_ffff : state.owner !== null) ||
        (state.phase === "completed") !== (snapshot?.phase === "finished") ||
        (snapshot && snapshot.phase !== "finished" && snapshot.phase !== "after_superstep")) fail();
    const complete = snapshot?.completedNodeIds ?? [];
    if (Boolean(state.detection) !== complete.includes("load") || (state.detection &&
        (!validRevision(state.detection.revision) || !hexId.test(state.detection.evidenceHash) ||
         state.detection.categories.some(category => !isCategory(category)) || new Set(state.detection.categories).size !== state.detection.categories.length))) fail();
    const expected = complete.includes("select") ? state.detection?.categories.filter(category => state.selection === null || state.selection === category) : [];
    if (JSON.stringify(state.selected) !== JSON.stringify(expected)) fail();
    for (const category of CATEGORIES) {
      const entry = state.bindings[category];
      if (Boolean(entry) !== (state.selected.includes(category) && complete.includes(`request-${category}`))) fail();
      if (entry && (!hexId.test(entry.hash) || entry.id !== proposalId(state.detectionId, state.detection!.evidenceHash, category, entry.hash))) fail();
      const attempts = state.attempts[category];
      if ((!entry && attempts.length) || attempts.length > (state.selection ? 1 : 2)) fail();
      for (const [i, item] of attempts.entries()) {
        const persisted = complete.includes(stepId("persist", category, i + 1));
        if (item.status === "reserved") { if (persisted || i !== attempts.length - 1 || !snapshot?.nextNodeIds.length) fail(); }
        else if (!persisted) fail();
        else if (item.status === "rejected") { if (!FAILURE_KINDS.includes(item.reason)) fail(); }
        else if (item.status === "pending-verification") {
          if (i !== attempts.length - 1 || item.proposal.proposalId !== entry?.id || item.proposal.targetFile !== TARGET[category] ||
              item.proposal.category !== category || item.proposal.originalSourceSha256 !== entry?.hash ||
              Object.keys(item.proposal).length !== proposalSchema.required.length ||
              Buffer.byteLength(item.proposal.replacementSource) > SOURCE_LIMIT) fail();
        } else fail();
      }
    }
    if (state.phase === "completed" && (!complete.includes("report") ||
        CATEGORIES.some(category => state.attempts[category].some(item => item.status === "reserved")))) fail();
    return { state, checkpoint: snapshot };
  } catch { return fail(); }
}
