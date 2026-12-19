import { AgentWorkflowRunner, NoopSandbox, OmegaRuntime, ProviderRegistry, ToolRegistry, jsonObjectSchema, tool,
  workflowRunRecord, type AgentWorkflow, type AgentWorkflowCheckpoint, type AgentWorkflowNode, type JsonObject,
  type WorkflowRunCreate, type WorkflowRunRecord } from "@future-agi/omega-core";
import { fingerprint } from "../orchestration/job.js";
import { openJobStore, ownerAlive } from "../orchestration/store.js";
import { admission, batch, planFor, readMaterial, LEGACY_STAGES, type Material, type Plan, type Stage } from "./plan.js";

const workflowId = "chronoguard-auth-verification";
const maxRuns = 10;
type Manifest = Omit<Plan["manifest"], "batches"> & { batches?: Plan["manifest"]["batches"] };
const actionsFor = (stages: readonly string[]) => ["bind", "admit", ...stages, "aggregate"];
const stagesFor = (manifest: Manifest) => manifest.batches?.map(batch => batch.stage) ?? LEGACY_STAGES;
const workflow = (stages: readonly string[]): AgentWorkflow => {
  const actions = actionsFor(stages);
  const nodes: AgentWorkflowNode[] = [{ id: "input", kind: "input" }, ...actions.map((action): AgentWorkflowNode => ({
    id: action, kind: "tool", config: { tool: "verify_auth", arguments: { action }, timeoutMs: 30_000 }
  })), { id: "report", kind: "output", config: { inputFrom: "nodes.aggregate.content" } }];
  return { id: workflowId, name: "Restricted authentication verification", version: "1", nodes, entryNodeIds: ["input"], outputNodeId: "report",
    edges: nodes.slice(1).map((node, index) => ({ id: `${nodes[index].id}-to-${node.id}`, source: nodes[index].id, target: node.id })) };
};

type Receipt = { stage: Stage; id: string; results: ReturnType<typeof batch> };
interface State {
  manifest: Manifest; phase: "running" | "interrupted" | "failed" | "completed";
  owner: number | null; runs: number; planned: number; admitted: boolean; reason: string | null; receipts: Receipt[];
}
interface Snapshot { state: State; checkpoint: AgentWorkflowCheckpoint | null }
const receiptId = (id: string, stage: Stage) => fingerprint("verification-batch", { id, stage });
function report(state: State) {
  const results = state.receipts.flatMap(receipt => receipt.results);
  const passed = results.filter(result => result.status === "passed").length;
  const failed = results.filter(result => result.status === "failed").length;
  const unsupported = results.length - passed - failed;
  const notRun = state.planned - results.length;
  return { verdict: state.reason ? "unsupported" : failed ? "failed" : unsupported || notRun ? "inconclusive" : "passed",
    reason: state.reason, planned: state.planned, passed, failed, unsupported, notRun };
}

export function readVerificationRecord(id: string, record: WorkflowRunRecord): Snapshot {
  const state = record.metadata?.state as unknown as State;
  const checkpoint = record.run.checkpoints[0] ?? null;
  const completed = checkpoint?.completedNodeIds ?? [];
  if (!state || record.id !== id || record.workflowId !== workflowId || record.run.id !== id || record.run.checkpoints.length > 1 ||
      record.metadata?.checksum !== fingerprint("verification-snapshot", { state, checkpoint }) ||
      fingerprint("verification-job", state.manifest) !== id || fingerprint("verification-graph", record.workflow) !== fingerprint("verification-graph", workflow(stagesFor(state.manifest))) ||
      (state.phase === "completed") !== (checkpoint?.phase === "finished") || state.admitted !== completed.includes("admit") ||
      !["running", "interrupted", "failed", "completed"].includes(state.phase) ||
      (state.phase === "running" ? !Number.isInteger(state.owner) || state.owner! < 1 || state.owner! > 0x7fff_ffff : state.owner !== null) ||
      !Number.isInteger(state.runs) || state.runs < 1 || state.runs > maxRuns ||
      state.receipts.length !== stagesFor(state.manifest).filter(stage => completed.includes(stage)).length ||
      (state.manifest.batches && state.planned !== state.manifest.batches.reduce((sum, batch) => sum + batch.count, 0)) ||
      state.receipts.some((receipt, i) => receipt.stage !== stagesFor(state.manifest)[i] || !completed.includes(receipt.stage) ||
        receipt.id !== receiptId(id, receipt.stage) || (state.manifest.batches && receipt.results.length !== (state.reason ? 0 : state.manifest.batches[i].count)))) {
    throw new Error("Inconsistent verification checkpoint.");
  }
  return { state, checkpoint };
}

function write(id: string, state: State, checkpoint: AgentWorkflowCheckpoint | null, previous?: WorkflowRunRecord, traceId?: string): WorkflowRunCreate {
  const snapshot = JSON.parse(JSON.stringify(checkpoint)) as AgentWorkflowCheckpoint | null;
  const at = snapshot?.createdAt ?? previous?.startedAt ?? new Date().toISOString();
  const record: WorkflowRunCreate = { workflow: workflow(stagesFor(state.manifest)), input: { input: { verificationId: id } },
    metadata: JSON.parse(JSON.stringify({ state, checksum: fingerprint("verification-snapshot", { state, checkpoint: snapshot }) })),
    ...(previous ? { createdAt: previous.createdAt } : {}), run: { id, workflowId, traceId: traceId ?? previous?.traceId ?? id,
      status: state.phase === "completed" ? "succeeded" : state.phase === "failed" ? "failed" : "waiting",
      startedAt: previous?.startedAt ?? at, endedAt: at, supersteps: (snapshot?.superstep ?? -1) + 1,
      steps: [], checkpoints: snapshot ? [snapshot] : [], output: state.phase === "completed" ? report(state) : null } };
  readVerificationRecord(id, workflowRunRecord(record));
  return record;
}

export function verificationView(id: string, { state, checkpoint }: Snapshot) {
  return { verificationId: id, manifest: state.manifest,
    status: state.phase === "running" && !ownerAlive(state.owner!) ? "interrupted" as const : state.phase,
    runs: state.runs, checkpoint: checkpoint && { id: checkpoint.id, phase: checkpoint.phase, nextNodes: checkpoint.nextNodeIds },
    report: state.phase === "completed" ? report(state) : null, receipts: state.receipts };
}

export async function inspectVerification(id: string) {
  const store = await openJobStore(id, false);
  try {
    const record = await store.get(id);
    if (!record) throw new Error("Unknown verification ID.");
    return verificationView(id, readVerificationRecord(id, record));
  } finally { store.close(); }
}

export interface Controls { readonly interruptAfter?: number; readonly load?: typeof readMaterial }
export async function startVerification(repairId: string, controls: Controls = {}) {
  const material = await (controls.load ?? readMaterial)(repairId);
  if (material.identity.repairId !== repairId) throw new Error("Repair identity mismatch.");
  return run(material, planFor(material), true, controls);
}
export async function resumeVerification(id: string, controls: Controls = {}) {
  const previous = await inspectVerification(id);
  const material = await (controls.load ?? readMaterial)(previous.manifest.repairId);
  const plan = planFor(material);
  if (plan.id !== id) throw new Error("Verification inputs changed; cannot resume.");
  return run(material, plan, false, controls);
}

async function run(material: Material, plan: Plan, fresh: boolean, { interruptAfter }: Controls) {
  const { id, manifest, stages } = plan;
  const stageNames = stagesFor(manifest);
  const actions = actionsFor(stageNames);
  if (interruptAfter !== undefined && (!Number.isInteger(interruptAfter) || interruptAfter < 1 || interruptAfter > actions.length + 1)) throw new Error("Invalid checkpoint interruption bound.");
  const store = await openJobStore(id, fresh);
  try {
    const claimed = await store.saveIf(id, previous => {
      if (fresh) {
        if (previous) throw new Error("Verification job already exists.");
        return write(id, { manifest, phase: "running", owner: process.pid, runs: 1, planned: Object.values(stages).flat().length,
          admitted: false, reason: null, receipts: [] }, null);
      }
      if (!previous) throw new Error("Unknown verification ID.");
      const { state, checkpoint } = readVerificationRecord(id, previous);
      if (state.phase === "completed" || state.runs >= maxRuns || (state.owner !== null && ownerAlive(state.owner))) throw new Error("Verification job is not resumable.");
      return write(id, { ...state, phase: "running", owner: process.pid, runs: state.runs + 1 }, checkpoint, previous);
    });
    if (!claimed) throw new Error("Verification claim failed.");
    let saved = readVerificationRecord(id, claimed);
    const attempt = saved.state.runs;
    const save = async (update: (value: Snapshot) => Snapshot, traceId?: string) => {
      const row = await store.saveIf(id, previous => {
        if (!previous) throw new Error("Verification record missing.");
        const current = readVerificationRecord(id, previous);
        if (current.state.owner !== process.pid || current.state.runs !== attempt) throw new Error("Verification ownership lost.");
        const next = update(current);
        return write(id, next.state, next.checkpoint, previous, traceId);
      });
      if (!row) throw new Error("Verification checkpoint write failed.");
      saved = readVerificationRecord(id, row);
    };
    let pending: ((state: State) => State) | undefined;
    const tools = new ToolRegistry({ validateInput: true }).register(tool({ name: "verify_auth", description: "Interpret a restricted authentication expression as data.",
      annotations: { readOnly: true, idempotent: true, approval: { mode: "never" } },
      inputSchema: jsonObjectSchema({ action: { enum: [...actions] } }, { required: ["action"], additionalProperties: false }),
      execute({ action }): JsonObject {
        if (action === "bind") return { planHash: manifest.planHash };
        if (action === "admit") {
          const reason = admission(material);
          pending = state => ({ ...state, admitted: true, reason });
          return { reason };
        }
        if (action === "aggregate") return report(saved.state);
        const stage = stageNames.find(value => value === action);
        if (!stage || !saved.state.admitted || saved.state.receipts.some(receipt => receipt.stage === stage)) throw new Error("Invalid verification stage.");
        const results = saved.state.reason ? [] : batch(material, stages[stage]);
        pending = state => ({ ...state, receipts: [...state.receipts, { stage, id: receiptId(id, stage), results }] });
        return { checked: results.length };
      } }));
    const runtime = new OmegaRuntime({ tools, providers: new ProviderRegistry(), sandboxFactory: () => new NoopSandbox(), autoTracing: false, journal: false, unannotatedTools: "ask" });
    const drain = new AbortController();
    let count = 0;
    const graph = workflow(stageNames);
    const runner = new AgentWorkflowRunner({ runtime, journal: false, durability: "sync", maxConcurrency: 1, maxSupersteps: graph.nodes.length + 1,
      onCheckpoint: async (checkpoint, context) => {
        if (checkpoint.phase === "failed") return;
        await save(({ state }) => {
          const next = pending?.(state) ?? state;
          return { state: checkpoint.phase === "finished" ? { ...next, phase: "completed", owner: null } : next, checkpoint };
        }, context.traceId);
        pending = undefined;
        if (checkpoint.phase === "after_superstep" && ++count === interruptAfter) drain.abort();
      } });
    const pause = (phase: "interrupted" | "failed") => save(current => ({ ...current, state: { ...current.state, phase, owner: null } }));
    try {
      const input = { input: { verificationId: id }, drain: drain.signal };
      const result = saved.checkpoint ? await runner.resume(graph, input, { checkpoint: saved.checkpoint }) : await runner.run(graph, input);
      if (result.status === "waiting" && drain.signal.aborted) await pause("interrupted");
      else if (result.status !== "succeeded" || saved.state.phase !== "completed") await pause("failed");
    } catch (error) {
      if (saved.state.phase === "running") await pause("failed");
      throw error;
    }
    return verificationView(id, saved);
  } finally { store.close(); }
}
