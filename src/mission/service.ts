import { workflowRunRecord, type AgentWorkflow, type ModelProvider, type WorkflowRunRecord } from "@future-agi/omega-core";
import { fingerprint } from "../orchestration/job.js";
import { openJobStore } from "../orchestration/store.js";
import { qualityForRevision } from "../quality/store.js";
import { agentId, consult, turnDiagnostic, type Role, type TurnReceipt } from "./agents.js";
import { baseline, investigate, probes, rules, verifyRule, type Probe, type Rule } from "./billing.js";
import { localDiagnostic } from "./ollama.js";

export class MissionHalt extends Error {}

export const missionModes = ["fixture", "live", "local", "local-3b"] as const;
export type Mission = { revision: string; mode: typeof missionModes[number]; watchId?: string };
export const isMissionMode = (value: unknown): value is Mission["mode"] => missionModes.some(mode => mode === value);
interface Decision { cause: "month-overflow" | "insufficient"; rule: Rule }
interface State {
  reserved: Role | null;
  investigator: ({ probe: Probe } & CommittedTurn) | null;
  reviewer: (Decision & CommittedTurn) | null;
  reservations: number;
}

type CommittedTurn = TurnReceipt & { completedAt: string; inputFingerprint: string };

// Omega provides the agent runtime. This single-record application checkpoint is the handoff barrier.
const graph: AgentWorkflow = { id: "chronoguard-calendar-mission-v1", name: "Calendar investigation handoff ledger",
  nodes: [{ id: "receipt", kind: "output" }], edges: [], entryNodeIds: ["receipt"], outputNodeId: "receipt" };
export function missionKey(mission: Mission) {
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(mission.revision) || !isMissionMode(mission.mode) ||
      (mission.watchId !== undefined && (mission.mode !== "local-3b" || !/^[a-f0-9]{64}$/.test(mission.watchId)))) {
    throw new Error("Invalid mission identity.");
  }
  return fingerprint(graph.id, mission);
}
const initial: State = { reserved: null, investigator: null, reviewer: null, reservations: 0 };
function read(id: string, record: WorkflowRunRecord): State {
  const state = record.metadata?.state as unknown as State;
  if (record.id !== id || record.workflowId !== graph.id || !state ||
      record.metadata?.checksum !== fingerprint("mission-state", { id, state }) ||
      (state.reserved !== null && state.reserved !== (state.investigator ? "reviewer" : "investigator")) ||
      (state.reviewer && (!state.investigator || state.reserved)) ||
      state.reservations !== Number(!!state.investigator) + Number(!!state.reviewer) + Number(!!state.reserved)) {
    throw new Error("Mission checkpoint is inconsistent.");
  }
  return state;
}

function fields(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (typeof value !== "object" || !value || Array.isArray(value) || Object.keys(value).length !== keys.length ||
      !keys.every(key => Object.hasOwn(value, key))) throw new Error("Invalid agent decision shape.");
  return value as Record<string, unknown>;
}

function receipt(role: Role, turn: CommittedTurn) {
  const { runId, traceId, activeMs, inputTokens, outputTokens, completedAt, inputFingerprint } = turn;
  return { agent: agentId(role), runId, traceId, activeMs, inputTokens, outputTokens, completedAt, inputFingerprint };
}

async function report(mission: Mission, id: string, state: State) {
  const { investigator, reviewer, reserved, reservations } = state;
  if (investigator && !probes.includes(investigator.probe) ||
      reviewer && (!rules.includes(reviewer.rule) || !["month-overflow", "insufficient"].includes(reviewer.cause))) {
    throw new Error("Invalid committed mission decision.");
  }
  const first = baseline();
  const followUp = investigator ? investigate(investigator.probe) : [];
  const mismatches = [...first, ...followUp].filter(row => row.actual !== row.expected);
  const supported = reviewer?.cause === "month-overflow" && mismatches.length > 0 &&
    mismatches.every(row => row.actual.slice(0, 7) > row.expected.slice(0, 7) && row.actual.slice(10) === row.expected.slice(10));
  return { id, revision: mission.revision, mode: mission.mode, status: reserved ? "held" : reviewer ? "reviewed" : "at-handoff",
    reservations, reserved, investigator: investigator && { ...receipt("investigator", investigator), probe: investigator.probe },
    baseline: first, followUp, reviewer: reviewer && { ...receipt("reviewer", reviewer), cause: reviewer.cause, rule: reviewer.rule },
    rootCause: supported ? { hypothesis: "month-overflow", evidence: mismatches.map(row => row.id), note: "Month normalization crossed the expected UTC month without changing UTC time." } : null,
    correction: supported && reviewer && investigator ? verifyRule(reviewer.rule, investigator.probe) : null,
    sonar: await qualityForRevision(mission.revision), tirion: "not-invoked", applied: false } as const;
}

/** Project a closed ledger without opening the writable store or invoking Omega. */
export async function inspectMission(mission: Mission, load: (id: string) => Promise<WorkflowRunRecord>) {
  const id = missionKey(mission);
  const state = read(id, await load(id));
  if (!state.reservations) throw new Error("No recorded mission turns.");
  return report(mission, id, state);
}

export async function runMission(mission: Mission, provider: () => ModelProvider, stopAfterHandoff = false) {
  const id = missionKey(mission);
  const store = await openJobStore(id, true);
  let state: State;
  async function update(action: (prior: State) => State) {
    const saved = await store.saveIf(id, before => {
      const next = action(before ? read(id, before) : initial);
      const at = new Date().toISOString();
      return workflowRunRecord({ workflow: graph, input: { input: { id } }, ...(before ? { createdAt: before.createdAt } : {}),
        metadata: JSON.parse(JSON.stringify({ state: next, checksum: fingerprint("mission-state", { id, state: next }) })),
        run: { id, traceId: id, workflowId: graph.id, status: next.reviewer ? "succeeded" : "waiting",
          startedAt: before?.startedAt ?? at, endedAt: at, supersteps: next.reservations, steps: [], checkpoints: [], output: null } });
    });
    if (!saved) throw new Error("Mission checkpoint could not be saved.");
    return read(id, saved);
  }
  async function turn(role: Role, input: object, commit: (value: unknown, prior: State, proof: CommittedTurn) => State) {
    // Create the provider locally first, so a missing credential never consumes an attempt.
    const selected = provider();
    state = await update(prior => {
      if (prior.reserved || prior[role] || (role === "reviewer" && !prior.investigator)) throw new Error("Mission turn unavailable.");
      return { ...prior, reserved: role, reservations: prior.reservations + 1 };
    });
    let receivedDecision = false;
    let validatedDecision = false;
    try {
      const { decision, turn: receipt } = await consult(role, input, selected, `${id}-${role}`);
      receivedDecision = true;
      const proof = { ...receipt, completedAt: new Date().toISOString(), inputFingerprint: fingerprint("mission-agent-input", input) };
      state = await update(prior => {
        if (prior.reserved !== role) throw new Error("Mission reservation changed.");
        const next = commit(decision, prior, proof);
        validatedDecision = true;
        return { ...next, reserved: null };
      });
    } catch {
      // Do not replay a potentially billed turn, or persist untrusted provider output/diagnostics.
      const detail = validatedDecision ? "checkpoint commit failed" : receivedDecision ? "decision failed mission validation or reservation check" : localDiagnostic(selected) ?? turnDiagnostic(selected);
      const hold = (mission.mode === "local" || mission.mode === "local-3b") ? "its local-only turn remains held" : "its reservation remains charged";
      throw new MissionHalt(`${role} did not commit (${detail}); ${hold}. No automatic retry.`);
    }
  }
  try {
    const record = await store.get(id);
    state = record ? read(id, record) : initial;
    if (state.reserved) throw new MissionHalt(`Prior ${state.reserved} turn has no committed decision (${state.reservations} ${(mission.mode === "local" || mission.mode === "local-3b") ? "local-only" : "charged"}); refusing replay.`);
    const first = baseline();
    if (!state.investigator) await turn("investigator", { baseline: first }, (value, prior, proof) => {
      const { probe } = fields(value, ["probe"]);
      if (!probes.includes(probe as Probe)) throw new Error("Unknown probe.");
      return { ...prior, investigator: { probe: probe as Probe, ...proof } };
    });
    const investigator = state.investigator!;
    const followUp = investigate(investigator.probe);
    if (!stopAfterHandoff && !state.reviewer) await turn("reviewer", { baseline: first, followUp, probe: investigator.probe }, (value, prior, proof) => {
      const { cause, rule } = fields(value, ["cause", "rule"]);
      if ((cause !== "month-overflow" && cause !== "insufficient") || !rules.includes(rule as Rule)) throw new Error("Unknown review decision.");
      return { ...prior, reviewer: { cause, rule: rule as Rule, ...proof } };
    });
    const result = await report(mission, id, state);
    if (!result.investigator) throw new Error("Missing committed investigator.");
    return { ...result, investigator: result.investigator };
  } finally { store.close(); }
}
