import { AgentWorkflowRunner, type AgentWorkflowCheckpoint, type JsonObject, type SqliteWorkflowRunStore } from "@future-agi/omega-core";
import { fingerprint } from "../orchestration/job.js";
import { inspectJob } from "../orchestration/service.js";
import { openJobStore, ownerAlive } from "../orchestration/store.js";
import { CONTRACTS, type FailureGroup } from "../temporal/evidence.js";
import { compareCodeUnits } from "../temporal/order.js";
import type { Category } from "../temporal/scenario.js";
import { buildPrompt, proposalId, validateProposal } from "./proposal.js";
import { bindLiveRepair, invokeAdmitted, isWatchOwnedRepair, type LiveOwner, type LiveTicket } from "./live-admission.js";
import { isCategory, sha256, TARGET, validRevision, type ReadSource } from "./source.js";
import { hexId, MAX_RUNS, readRecord, repairId, startState, summary, writeRecord,
  type Attempt, type DetectionBinding, type FailureKind, type RepairState, type StoredRepair } from "./store.js";
import { repairGraph, repairRuntime } from "./workflow.js";

export type ModelResponse = ({ readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly reason: FailureKind }) & {
  readonly termination?: "confirmed" | "uncertain";
};
export interface InvocationBinding { readonly category: Category; readonly sourceHash: string; readonly proposalId: string; readonly slot: number;
  readonly ticket?: LiveTicket; readonly signal?: AbortSignal }
export type InvokeTirion = (prompt: string, binding?: InvocationBinding) => Promise<ModelResponse>;
export interface DetectionInput { readonly revision: string; readonly evidenceHash: string; readonly groups: readonly FailureGroup[] }
export interface RepairDependencies {
  readonly readSource: ReadSource;
  readonly invoke: InvokeTirion;
  readonly live?: LiveOwner;
  readonly signal?: AbortSignal;
  readonly loadDetection?: (id: string) => Promise<DetectionInput>;
}
export interface RepairControls { readonly interruptAfter?: number; readonly offline?: boolean }

/** Offline recovery can finish already reserved/persisted work, but cannot prepare new provider work. */
export function offlineRepairBlocked({ state, checkpoint }: StoredRepair): boolean {
  return checkpoint?.nextNodeIds.some(node => {
    const [action, category, slot] = node.split("-");
    if (!isCategory(category) || !state.selected.includes(category)) return false;
    if (action === "request") return true;
    if (action !== "invoke") return false;
    const attempts = state.attempts[category];
    const prior = attempts.at(-1);
    return !attempts[Number(slot) - 1] && prior?.status !== "pending-verification" &&
      !(prior?.status === "rejected" && ["unsafe-result", "source-changed", "budget-exhausted", "termination-unconfirmed"].includes(prior.reason));
  }) ?? false;
}

async function loadCompleted(id: string): Promise<DetectionInput> {
  const input = await inspectJob(id);
  if (input.status !== "completed" || !input.report || !input.evidenceFingerprint) throw new Error("A completed detection job is required.");
  return { revision: input.spec.sourceRevision, evidenceHash: input.evidenceFingerprint, groups: input.report.failureGroups };
}

function binding(input: DetectionInput): DetectionBinding {
  if (!validRevision(input.revision) || !hexId.test(input.evidenceHash)) throw new Error("Detection evidence lacks verified identity metadata.");
  const categories = input.groups.filter(group => isCategory(group.category) && group.rule === CONTRACTS[group.category] &&
    group.reproductions.some(item => item.status === "mismatch")).map(group => group.category).sort(compareCodeUnits);
  if (new Set(categories).size !== categories.length) throw new Error("Duplicated detection categories.");
  return { revision: input.revision, evidenceHash: input.evidenceHash, categories };
}

function view(id: string, { state, checkpoint }: StoredRepair) {
  const interrupted = state.phase === "running" && !ownerAlive(state.owner!);
  return { repairId: id, detectionId: state.detectionId, status: interrupted ? "interrupted" as const : state.phase,
    run: state.runs, selection: state.selection, sourceRevision: state.detection?.revision ?? null,
    detectionEvidenceSha256: state.detection?.evidenceHash ?? null, summary: summary(state),
    checkpoint: checkpoint && { id: checkpoint.id, phase: checkpoint.phase, superstep: checkpoint.superstep, nextNodes: checkpoint.nextNodeIds },
    categories: state.selected.map(category => ({ category, proposalId: state.bindings[category]?.id ?? null, attempts: state.attempts[category] })) };
}

export async function inspectRepair(id: string) {
  const store = await openJobStore(id, false);
  try {
    const record = await store.get(id);
    if (!record) throw new Error("Unknown repair job.");
    return view(id, readRecord(id, record));
  } finally { store.close(); }
}

export async function startRepair(detectionId: string, selection: Category | null, deps: RepairDependencies, controls: RepairControls = {}) {
  const id = repairId(detectionId);
  if (selection !== null && !isCategory(selection)) throw new Error("Unknown repair category.");
  const source = await (deps.loadDetection ?? loadCompleted)(detectionId);
  const metadata = binding(source);
  if (selection !== null && !metadata.categories.includes(selection)) throw new Error("There is no mismatch in the requested category.");
  return runRepair(id, startState(detectionId, selection), deps, controls);
}

export async function resumeRepair(id: string, deps: RepairDependencies, controls: RepairControls = {}) {
  return runRepair(id, null, deps, controls);
}

async function runRepair(id: string, initial: RepairState | null, deps: RepairDependencies, { interruptAfter, offline }: RepairControls) {
  if (interruptAfter !== undefined && (!Number.isInteger(interruptAfter) || interruptAfter < 1 || interruptAfter > 32)) throw new Error("interrupt-after must be 1–32 checkpoints.");
  if (deps.live && !offline) await bindLiveRepair(id, deps.live);
  else if (offline && await isWatchOwnedRepair(id)) throw new Error("Night Watch owns this repair.");
  const store = await openJobStore(id, initial !== null);
  try {
    const claimed = await store.saveIf(id, current => {
      if (!current) {
        if (!initial) throw new Error("Unknown repair job.");
        return writeRecord(id, initial, null);
      }
      const { state, checkpoint } = readRecord(id, current);
      if (initial) throw new Error("Repair job already exists; inspect or resume by repair ID.");
      if (state.phase === "completed") throw new Error("Repair job already completed; inspect its report.");
      if (state.owner !== null && ownerAlive(state.owner)) throw new Error("Repair job has a live worker.");
      if (state.runs >= MAX_RUNS) throw new Error("Repair recovery limit reached.");
      if (offline && offlineRepairBlocked({ state, checkpoint })) throw new Error("Offline repair requires provider work.");
      return writeRecord(id, { ...state, phase: "running", owner: process.pid, runs: state.runs + 1 }, checkpoint, current);
    });
    if (!claimed) throw new Error("Repair claim failed.");
    return await executeRepair(store, id, readRecord(id, claimed), deps, interruptAfter, offline);
  } finally { store.close(); }
}

async function executeRepair(store: SqliteWorkflowRunStore, id: string, initial: StoredRepair, deps: RepairDependencies, interruptAfter?: number, offline = false) {
  let saved = initial;
  let detection: DetectionInput | undefined;
  let stage: ((state: RepairState) => RepairState) | undefined;
  let response: ModelResponse | undefined;
  let verdict: Attempt | undefined;
  const drain = new AbortController();
  let checkpoints = 0;
  const graph = repairGraph(initial.state.selection);
  const mutate = async (update: (current: StoredRepair) => StoredRepair, traceId?: string) => {
    const record = await store.saveIf(id, current => {
      if (!current) throw new Error("Repair job disappeared.");
      const stored = readRecord(id, current);
      if (stored.state.owner !== process.pid || stored.state.runs !== initial.state.runs) throw new Error("Lost repair job claim.");
      const next = update(stored);
      return writeRecord(id, next.state, next.checkpoint, current, traceId);
    });
    if (!record) throw new Error("Repair checkpoint save failed.");
    saved = readRecord(id, record);
  };
  const sourceFor = async (category: Category) => {
    const revision = saved.state.detection?.revision;
    if (!revision) throw new Error("No bound detection revision.");
    const source = await deps.readSource(category, revision);
    if (source.category !== category || source.revision !== revision || source.targetFile !== TARGET[category] || source.hash !== sha256(source.source)) {
      throw new Error("Source identity could not be verified.");
    }
    const previous = saved.state.bindings[category];
    if (previous && previous.hash !== source.hash) throw new Error("Repair source changed.");
    return source;
  };
  const groupFor = (category: Category) => {
    const group = detection?.groups.find(item => item.category === category && item.rule === CONTRACTS[category]);
    if (!group) throw new Error("Repair mismatch evidence unavailable.");
    return group;
  };
  const markAttempt = (state: RepairState, category: Category, slot: number, attempt: Attempt): RepairState => {
    const copy = [...state.attempts[category]];
    copy[slot - 1] = attempt;
    return { ...state, attempts: { ...state.attempts, [category]: copy } };
  };
  const replaceAttempt = (category: Category, slot: number, attempt: Attempt) => (state: RepairState): RepairState => {
    if (state.attempts[category][slot - 1]?.status !== "reserved") throw new Error("Reserved attempt missing.");
    return markAttempt(state, category, slot, attempt);
  };
  const runtime = repairRuntime(async ({ action, category, slot }): Promise<JsonObject> => {
    const state = saved.state;
    if (action === "load") {
      detection = await (deps.loadDetection ?? loadCompleted)(state.detectionId);
      const metadata = binding(detection);
      stage = current => ({ ...current, detection: metadata });
      return { evidenceLoaded: true };
    }
    if (action === "select") {
      const selected = state.detection?.categories.filter(value => state.selection === null || state.selection === value) ?? [];
      stage = current => ({ ...current, selected });
      return { categories: selected };
    }
    if (action === "aggregate") return summary(state);
    if (!isCategory(category)) throw new Error("Invalid workflow category.");
    if (!state.selected.includes(category)) return { skipped: true };
    if (action === "request") {
      if (offline) throw new Error("Unexpected offline repair request.");
      const source = await sourceFor(category);
      const proposal = proposalId(state.detectionId, state.detection!.evidenceHash, category, source.hash);
      buildPrompt(proposal, source, groupFor(category));
      stage = current => ({ ...current, bindings: { ...current.bindings, [category]: { id: proposal, hash: source.hash } } });
      return { prepared: true };
    }
    if (slot !== 1 && slot !== 2) throw new Error("Invalid attempt slot.");
    const request = state.bindings[category];
    if (!request) throw new Error("Missing repair request.");
    const attempt = state.attempts[category][slot - 1];
    if (action === "invoke") {
      response = undefined;
      verdict = undefined;
      if (attempt?.status === "reserved") return { recoveredReservation: true };
      const previous = state.attempts[category].at(-1);
      if (attempt || previous?.status === "pending-verification" ||
          (previous?.status === "rejected" && ["unsafe-result", "source-changed", "budget-exhausted", "termination-unconfirmed"].includes(previous.reason))) return { skipped: true };
      if (slot !== state.attempts[category].length + 1) throw new Error("Nonsequential attempt.");
      if (offline) throw new Error("Unexpected offline provider invocation.");
      const prompt = buildPrompt(request.id, await sourceFor(category), groupFor(category));
      // The reservation survives a crash even if the subprocess never starts or never returns.
      await mutate(current => ({ ...current, state: markAttempt(current.state, category, slot, { status: "reserved" }) }));
      const invoke = (ticket?: LiveTicket) => deps.invoke(prompt, { category, sourceHash: request.hash, proposalId: request.id, slot, ticket, signal: deps.signal });
      try {
        response = deps.signal?.aborted ? { ok: false, reason: "interrupted" } :
          deps.live ? await invokeAdmitted(id, deps.live, invoke) : await invoke();
      } catch { response = { ok: false, reason: "launch-failed" }; }
      return { attempted: true };
    }
    if (attempt?.status !== "reserved") return { skipped: true };
    if (action === "validate") {
      if (!response || !response.ok) verdict = { status: "rejected", reason: response?.reason ?? "interrupted" };
      else {
        let source;
        try { source = await sourceFor(category); }
        catch { verdict = { status: "rejected", reason: "source-changed" }; }
        if (source) {
          try { verdict = { status: "pending-verification", proposal: validateProposal(response.value, request.id, source) }; }
          catch { verdict = { status: "rejected", reason: "invalid-proposal" }; }
        }
      }
      response = undefined;
      return { checked: true };
    }
    if (action !== "persist") throw new Error("Unknown repair workflow action.");
    stage = replaceAttempt(category, slot, verdict ?? { status: "rejected", reason: "interrupted" });
    verdict = undefined;
    return { staged: true };
  });
  const runner = new AgentWorkflowRunner({ runtime, journal: false, durability: "sync", maxConcurrency: 1, maxSupersteps: graph.nodes.length + 1,
    onCheckpoint: async (checkpoint, context) => {
      if (checkpoint.phase === "failed") return;
      await mutate(current => {
        const state = stage?.(current.state) ?? current.state;
        return { state: checkpoint.phase === "finished" ? { ...state, phase: "completed", owner: null } : state, checkpoint };
      }, context.traceId);
      stage = undefined;
      if (checkpoint.phase === "after_superstep" && (++checkpoints === interruptAfter || (offline && offlineRepairBlocked(saved)))) drain.abort();
    } });
  const pause = (phase: "interrupted" | "failed") => mutate(current => ({ ...current, state: { ...current.state, phase, owner: null } }));
  try {
    if (saved.state.detection) {
      detection = await (deps.loadDetection ?? loadCompleted)(saved.state.detectionId);
      if (fingerprint("repair-detection", binding(detection)) !== fingerprint("repair-detection", saved.state.detection)) throw new Error("Detection evidence changed.");
    }
    const input = { input: { repairId: id }, drain: drain.signal };
    const run = saved.checkpoint ? await runner.resume(graph, input, { checkpoint: saved.checkpoint }) : await runner.run(graph, input);
    if (run.status === "waiting" && drain.signal.aborted) await pause("interrupted");
    else if (run.status !== "succeeded" || saved.state.phase !== "completed") await pause("failed");
  } catch (error) {
    if (saved.state.phase === "running") await pause("failed");
    throw error;
  }
  return view(id, saved);
}
