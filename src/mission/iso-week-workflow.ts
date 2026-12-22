import { AgentWorkflowRunner, NoopSandbox, OmegaRuntime, ProviderRegistry, ToolRegistry, jsonObjectSchema, tool,
  workflowRunRecord, type AgentWorkflow, type AgentWorkflowCheckpoint, type WorkflowRunRecord } from "@future-agi/omega-core";
import { fingerprint } from "../orchestration/job.js";
import { openJobStore, ownerAlive } from "../orchestration/store.js";
import { citations, reproduceIsoWeek, verifyIsoWeek } from "./iso-week-evidence.js";

const stages = ["baseline", "candidate"] as const;
type Stage = typeof stages[number];
const graph: AgentWorkflow = { id: "chronoguard-iso-week-v1", name: "ISO week investigation", entryNodeIds: ["baseline"], outputNodeId: "report",
  nodes: [...stages.map(action => ({ id: action, kind: "tool" as const, config: { tool: "iso_week_stage", arguments: { action } } })),
    { id: "report", kind: "output", config: { inputFrom: "nodes.candidate.content" } }],
  edges: [{ id: "baseline-to-candidate", source: "baseline", target: "candidate" }, { id: "candidate-to-report", source: "candidate", target: "report" }] };

type Receipt = { stage: Stage; checkpoint: string; at: string; result: ReturnType<typeof verifyIsoWeek> };
type State = { citations: typeof citations; owner: number | null; runs: number; receipts: Receipt[]; resumedFrom: string | null };
const sha = /^[a-f0-9]{64}$/;

export function isoWeekId(label: string) {
  if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(label)) throw new Error("Use a short lowercase investigation label.");
  return fingerprint(graph.id, label);
}

function read(id: string, record: WorkflowRunRecord) {
  const state = record.metadata?.state as unknown as State;
  const checkpoint = record.run.checkpoints[0] ?? null;
  const completed = stages.filter(stage => checkpoint?.completedNodeIds.includes(stage));
  if (!sha.test(id) || record.id !== id || record.workflowId !== graph.id || !state ||
      record.metadata?.checksum !== fingerprint(graph.id, { state, checkpoint }) ||
      fingerprint("iso-week-citations", state.citations) !== fingerprint("iso-week-citations", citations) ||
      !Number.isInteger(state.runs) || state.runs < 1 || state.runs > 3 ||
      (state.owner !== null && (!Number.isInteger(state.owner) || state.owner < 1 || state.owner > 0x7fff_ffff)) ||
      (checkpoint?.phase === "finished") !== (state.owner === null) ||
      !Array.isArray(state.receipts) || state.receipts.length !== completed.length ||
      state.receipts.some((receipt, index) => receipt.stage !== stages[index] || receipt.stage !== completed[index])) {
    throw new Error("Inconsistent ISO week investigation checkpoint.");
  }
  return { state, checkpoint };
}

export function inspectIsoWeek(id: string, record: WorkflowRunRecord) {
  const { state, checkpoint } = read(id, record);
  const [baseline, candidate] = state.receipts;
  return { mode: "iso-week" as const, id, status: state.owner === null ? "completed" : ownerAlive(state.owner) ? "running" : "interrupted",
    runs: state.runs, resumedFrom: state.resumedFrom, checkpoint: checkpoint && { id: checkpoint.id, phase: checkpoint.phase, next: checkpoint.nextNodeIds },
    traceId: record.traceId, citations, baseline: baseline ?? null, candidate: candidate ?? null,
    verdict: candidate && baseline ? (baseline.result.mismatches > 0 && candidate.result.mismatches === 0 &&
      candidate.result.oracleFingerprint === baseline.result.oracleFingerprint ? "verified" : "rejected") : "pending" };
}

/** Fixed-data workflow. The optional callback is for observing a committed checkpoint in local tests. */
export async function runIsoWeek(id: string, resume = false, committed?: (receipt: Receipt) => Promise<void>) {
  const store = await openJobStore(id, !resume);
  try {
    const save = (state: State, checkpoint: AgentWorkflowCheckpoint | null, previous?: WorkflowRunRecord, traceId?: string) => {
      const normalized = JSON.parse(JSON.stringify(checkpoint)) as AgentWorkflowCheckpoint | null;
      const at = normalized?.createdAt ?? new Date().toISOString();
      return workflowRunRecord({ workflow: graph, input: { input: { id } }, ...(previous ? { createdAt: previous.createdAt } : {}),
        metadata: JSON.parse(JSON.stringify({ state, checksum: fingerprint(graph.id, { state, checkpoint: normalized }) })),
        run: { id, traceId: traceId ?? previous?.traceId ?? id, workflowId: graph.id, startedAt: previous?.startedAt ?? at, endedAt: at,
          status: state.owner === null ? "succeeded" : "waiting", supersteps: (normalized?.superstep ?? -1) + 1,
          steps: [], checkpoints: normalized ? [normalized] : [], output: null } });
    };
    let saved = await store.saveIf(id, previous => {
      if (!previous && !resume) return save({ citations, owner: process.pid, runs: 1, receipts: [], resumedFrom: null }, null);
      if (!previous || !resume) throw new Error("Use resume for an existing investigation.");
      const { state, checkpoint } = read(id, previous);
      if (state.owner === null || ownerAlive(state.owner) || state.runs >= 3) throw new Error("Investigation is not resumable.");
      return save({ ...state, owner: process.pid, runs: state.runs + 1, resumedFrom: checkpoint?.id ?? null }, checkpoint, previous);
    });
    if (!saved) throw new Error("Could not claim the investigation.");
    const initial = read(id, saved);
    let pending: Omit<Receipt, "checkpoint" | "at"> | undefined;
    const tools = new ToolRegistry({ validateInput: true }).register(tool({ name: "iso_week_stage", description: "Verify synthetic ISO week dates locally.",
      annotations: { readOnly: true, idempotent: true, approval: { mode: "never" } },
      inputSchema: jsonObjectSchema({ action: { enum: [...stages] } }, { required: ["action"], additionalProperties: false }),
      execute({ action }) {
        if (action !== "baseline" && action !== "candidate") throw new Error("Unknown verification stage.");
        if (!saved || pending || stages[read(id, saved).state.receipts.length] !== action) throw new Error("Verification stage would replay or run out of order.");
        const result = action === "baseline" ? reproduceIsoWeek() : verifyIsoWeek();
        pending = { stage: action, result };
        return result;
      } }));
    const runtime = new OmegaRuntime({ tools, providers: new ProviderRegistry(), sandboxFactory: () => new NoopSandbox(),
      autoTracing: false, journal: false, unannotatedTools: "ask" });
    const runner = new AgentWorkflowRunner({ runtime, journal: false, durability: "sync", maxConcurrency: 1, maxSupersteps: 4,
      onCheckpoint: async (checkpoint, context) => {
        if (checkpoint.phase !== "after_superstep" && checkpoint.phase !== "finished") return;
        const receipt = pending && { ...pending, checkpoint: checkpoint.id, at: checkpoint.createdAt };
        saved = await store.saveIf(id, previous => {
          if (!previous) throw new Error("Investigation record disappeared.");
          const { state } = read(id, previous);
          if (state.owner !== process.pid || state.runs !== initial.state.runs) throw new Error("Investigation ownership lost.");
          return save({ ...state, owner: checkpoint.phase === "finished" ? null : process.pid,
            receipts: receipt ? [...state.receipts, receipt] : state.receipts }, checkpoint, previous, context.traceId);
        });
        if (!saved) throw new Error("Could not persist the investigation checkpoint.");
        pending = undefined;
        if (receipt) await committed?.(receipt);
      } });
    const input = { input: { id } };
    const result = initial.checkpoint ? await runner.resume(graph, input, { checkpoint: initial.checkpoint }) : await runner.run(graph, input);
    if (result.status !== "succeeded" || !saved) throw new Error("ISO week investigation failed.");
    return inspectIsoWeek(id, saved);
  } finally { store.close(); }
}
