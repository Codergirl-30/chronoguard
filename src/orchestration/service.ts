import { AgentWorkflowRunner, type AgentWorkflowCheckpoint, type SqliteWorkflowRunStore } from "@future-agi/omega-core";
import { detectScenarios } from "../temporal/detector.js";
import { generateScenarios } from "../temporal/generator.js";
import type { Scenario } from "../temporal/scenario.js";
import { aggregateBatches, batchIdFor, checkedSpec, fingerprint, jobIdFor, MAX_ATTEMPTS, reportReference, sweepOptions,
  type BatchReceipt, type JobSpec, type JobState, type ScenarioPlan } from "./job.js";
import { openJobStore, ownerAlive, packRecord, TIMEZONE_VERSION, unpackRecord } from "./store.js";
import { batchNodeId, buildRuntime, buildWorkflow } from "./workflow.js";

export interface RunControls {
  readonly interruptAfter?: number;
  /** Integration observer; runs after computation and before any batch checkpoint write. */
  readonly onBatchComputed?: (batch: BatchReceipt) => Promise<void>;
}

function progress(id: string, state: JobState, checkpoint: AgentWorkflowCheckpoint | null) {
  const orphaned = state.status === "running" && !ownerAlive(state.ownerPid!);
  return {
    jobId: id, spec: state.spec, status: orphaned ? "interrupted" as const : state.status,
    interruption: orphaned ? "worker-terminated" : state.status === "interrupted" ? "requested" : null,
    attempts: state.attempts, resumed: state.attempts > 1, failure: state.failure,
    checkpoint: checkpoint && { id: checkpoint.id, phase: checkpoint.phase, superstep: checkpoint.superstep, nextNodes: checkpoint.nextNodeIds },
    batchesCompleted: state.batches.length,
    scenariosProcessed: state.batches.reduce((total, batch) => total + batch.scenarioIds.length, 0),
    scenariosPlanned: state.plan?.count ?? null,
    batchIds: state.batches.map(batch => batch.id),
    evidenceFingerprint: state.report ? reportReference(id, state.report).evidenceFingerprint : null,
    report: state.report
  };
}

export async function inspectJob(id: string) {
  const store = await openJobStore(id, false);
  try {
    const record = await store.get(id);
    if (!record) throw new Error("Unknown job ID.");
    const { state, checkpoint } = unpackRecord(id, record);
    return progress(id, state, checkpoint);
  } finally { store.close(); }
}

export async function startJob(spec: JobSpec, controls: RunControls = {}) {
  const normalized = checkedSpec(spec);
  return runJob(jobIdFor(normalized), normalized, controls);
}

export async function resumeJob(id: string, controls: RunControls = {}) {
  return runJob(id, undefined, controls);
}

async function runJob(id: string, spec: JobSpec | undefined, controls: RunControls) {
  const { interruptAfter } = controls;
  if (interruptAfter !== undefined && (!Number.isInteger(interruptAfter) || interruptAfter < 1 || interruptAfter > 100)) {
    throw new RangeError("interrupt-after must be 1–100.");
  }
  const store = await openJobStore(id, spec !== undefined);
  try {
    const claimed = await store.saveIf(id, current => {
      if (current) {
        const { state, checkpoint } = unpackRecord(id, current);
        if (spec) throw new Error("Job already exists; inspect or resume it by ID.");
        if (state.status === "completed") throw new Error("Job already completed; inspect its report.");
        if (state.status === "running" && ownerAlive(state.ownerPid!)) throw new Error("Job is owned by a live worker.");
        if (state.attempts >= MAX_ATTEMPTS) throw new Error("Job attempt limit reached.");
        if (state.timezoneVersion !== TIMEZONE_VERSION) throw new Error("Timezone data version changed; cannot safely resume this job.");
        return packRecord(id, { ...state, status: "running", ownerPid: process.pid, attempts: state.attempts + 1, failure: null }, checkpoint, current);
      }
      if (!spec) throw new Error("Unknown job ID.");
      return packRecord(id, {
        spec, status: "running", attempts: 1, ownerPid: process.pid, plan: null, batches: [], report: null, failure: null,
        timezoneVersion: TIMEZONE_VERSION
      }, null);
    });
    if (!claimed) throw new Error("Could not claim job.");
    const { state, checkpoint } = unpackRecord(id, claimed);
    return await runClaimed(store, id, state, checkpoint, controls);
  } finally { store.close(); }
}

async function runClaimed(store: SqliteWorkflowRunStore, id: string, initial: JobState,
  checkpoint: AgentWorkflowCheckpoint | null, controls: RunControls) {
  let state = initial;
  let scenarios: Scenario[] = [];
  let pendingPlan: ScenarioPlan | null = null;
  let pendingBatch: BatchReceipt | null = null;
  let pendingReport: JobState["report"] = null;
  const drain = new AbortController();
  const workflow = buildWorkflow(state.spec);
  const initialBatches = state.batches.length;
  const ownSave = async (update: (saved: JobState, prior: AgentWorkflowCheckpoint | null) => {
    state: JobState; checkpoint: AgentWorkflowCheckpoint | null
  }, traceId?: string) => {
    const record = await store.saveIf(id, current => {
      if (!current) throw new Error("Claimed job disappeared.");
      const saved = unpackRecord(id, current);
      if (saved.state.ownerPid !== process.pid || saved.state.attempts !== initial.attempts) throw new Error("Lost job ownership.");
      const next = update(saved.state, saved.checkpoint);
      return packRecord(id, next.state, next.checkpoint, current, traceId);
    });
    if (!record) throw new Error("Could not update owned job.");
    state = unpackRecord(id, record).state;
  };
  const generate = (): ScenarioPlan => {
    scenarios = generateScenarios(sweepOptions(state.spec));
    return { count: scenarios.length, fingerprint: fingerprint("scenario-plan", scenarios.map(scenario => scenario.id)) };
  };
  const makeReport = () => {
    const report = aggregateBatches(state.batches);
    if (!state.plan || report.summary.totalScenarios !== state.plan.count) throw new Error("Batch ledger is incomplete.");
    return report;
  };
  try {
    if (state.plan) {
      const regenerated = generate();
      if (regenerated.fingerprint !== state.plan.fingerprint || regenerated.count !== state.plan.count ||
          state.batches.flatMap(batch => batch.scenarioIds).some((scenarioId, index) => scenarios[index]?.id !== scenarioId)) {
        throw new Error("Scenario plan no longer matches the checkpoint.");
      }
    }
    const runtime = buildRuntime({
      initialize: () => ({ jobId: id }),
      generate: () => {
        pendingPlan = generate();
        return { count: pendingPlan.count };
      },
      batch: async index => {
        if (!state.plan || index !== state.batches.length || pendingBatch) throw new Error("Unexpected batch index.");
        const start = index * state.spec.batchSize;
        const batch = scenarios.slice(start, start + state.spec.batchSize);
        if (!batch.length) throw new Error("Empty batch.");
        const scenarioIds = batch.map(scenario => scenario.id);
        pendingBatch = { index, id: batchIdFor(id, index, scenarioIds), scenarioIds, report: detectScenarios(batch) };
        await controls.onBatchComputed?.(pendingBatch);
        return { done: start + batch.length === scenarios.length, count: batch.length };
      },
      aggregate: () => ({ summary: { ...makeReport().summary } }),
      persist: () => {
        pendingReport = makeReport();
        return reportReference(id, pendingReport);
      }
    });
    const runner = new AgentWorkflowRunner({
      runtime, journal: false, maxConcurrency: 1, maxSupersteps: workflow.nodes.length + 1, durability: "sync",
      onCheckpoint: async (next, context) => {
        // A failed superstep is never a commit: retain the previous successful barrier.
        if (next.phase === "failed") return;
        const completed = next.completedNodeIds;
        const plan = pendingPlan;
        const batch = pendingBatch;
        const report = pendingReport;
        if ((plan && !completed.includes("generate")) || (batch && !completed.includes(batchNodeId(batch.index))) ||
            (report && !completed.includes("persist"))) throw new Error("Staged evidence does not match the checkpoint.");
        await ownSave(saved => ({
          state: {
            ...saved, plan: plan ?? saved.plan, batches: batch ? [...saved.batches, batch] : saved.batches,
            report: report ?? saved.report,
            ...(next.phase === "finished" ? { status: "completed" as const, ownerPid: null } : {})
          },
          checkpoint: next
        }), context.traceId);
        pendingPlan = null;
        pendingBatch = null;
        pendingReport = null;
        if (batch && controls.interruptAfter !== undefined && state.batches.length - initialBatches === controls.interruptAfter) drain.abort();
      }
    });
    const input = { input: { jobId: id }, drain: drain.signal };
    const run = checkpoint ? await runner.resume(workflow, input, { checkpoint }) : await runner.run(workflow, input);
    if (run.status === "waiting" && drain.signal.aborted) {
      await ownSave((saved, prior) => ({ state: { ...saved, status: "interrupted", ownerPid: null }, checkpoint: prior }));
    } else if (run.status !== "succeeded") {
      await ownSave((saved, prior) => ({ state: { ...saved, status: "failed", ownerPid: null, failure: "omega-failed" }, checkpoint: prior }));
    } else if (state.status !== "completed") {
      throw new Error("Omega completed without a terminal checkpoint.");
    }
  } catch (error) {
    if (state.status === "running") {
      await ownSave((saved, prior) => ({ state: { ...saved, status: "failed", ownerPid: null, failure: "runner-aborted" }, checkpoint: prior }));
    }
    throw error;
  }
  const final = await store.get(id);
  if (!final) throw new Error("Claimed job disappeared.");
  const saved = unpackRecord(id, final);
  return progress(id, saved.state, saved.checkpoint);
}
