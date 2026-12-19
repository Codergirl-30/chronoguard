import type { WorkflowRunRecord } from "@future-agi/omega-core";
import { fingerprint, reportReference, sweepOptions } from "../orchestration/job.js";
import { inspectJob, resumeJob, startJob } from "../orchestration/service.js";
import { openJobStore, TIMEZONE_VERSION, unpackRecord } from "../orchestration/store.js";
import { inspectRepair, resumeRepair, startRepair, type RepairDependencies } from "../repair/service.js";
import { readRecord } from "../repair/store.js";
import { CONTRACTS } from "../temporal/evidence.js";
import { generateScenarios } from "../temporal/generator.js";
import { planFor, readMaterial } from "../verification/plan.js";
import { inspectVerification, resumeVerification, startVerification } from "../verification/workflow.js";
import type { DetectionHandoff, Partition, RepairAssignment } from "./plan.js";
import type { RepairHandoff, VerificationHandoff } from "./store.js";

export async function childRecord(id: string): Promise<WorkflowRunRecord | undefined> {
  let store;
  try { store = await openJobStore(id, false); }
  catch (error) { if (error instanceof Error && error.message === "Unknown job ID.") return undefined; throw error; }
  try { return await store.get(id); } finally { store.close(); }
}

export async function detectionReceipt(partition: Partition): Promise<DetectionHandoff> {
  const row = await childRecord(partition.id);
  if (!row) throw new Error("Missing detection checkpoint.");
  const { state, checkpoint } = unpackRecord(partition.id, row);
  if (state.status !== "completed" || !state.report || !checkpoint || state.timezoneVersion !== TIMEZONE_VERSION ||
      fingerprint("campaign-spec", state.spec) !== fingerprint("campaign-spec", partition.spec)) throw new Error("Detection binding mismatch.");
  const generated = generateScenarios(sweepOptions(partition.spec));
  const ids = state.batches.flatMap(batch => batch.scenarioIds);
  if (ids.length !== generated.length || ids.some((id, index) => id !== generated[index].id)) throw new Error("Detection plan drift.");
  const byId = new Map(generated.map(scenario => [scenario.id, scenario]));
  const evidence = state.report.failureGroups.flatMap(group => group.reproductions.flatMap(item => {
    if (item.status !== "mismatch") return [];
    if (group.category !== item.scenario.category || group.rule !== CONTRACTS[group.category] ||
        fingerprint("bound-scenario", item.scenario) !== fingerprint("bound-scenario", byId.get(item.scenario.id) ?? null)) throw new Error("Unbound mismatch evidence.");
    return [{ category: group.category, scenarioId: item.scenario.id, fingerprint: item.fingerprint }];
  }));
  return { id: partition.id, checkpoint: checkpoint.id, evidenceHash: reportReference(partition.id, state.report).evidenceFingerprint,
    attempts: state.attempts, coverage: ids, summary: state.report.summary, evidence };
}

export async function detect(partition: Partition) {
  const existing = await childRecord(partition.id);
  const prior = existing ? await inspectJob(partition.id) : null;
  if (prior?.status === "running") throw new Error("Detection worker is still live.");
  if (!prior) await startJob(partition.spec);
  else if (prior.status !== "completed") await resumeJob(partition.id);
  return { receipt: await detectionReceipt(partition), reused: prior?.status === "completed" };
}

export async function repair(assignment: RepairAssignment, detection: DetectionHandoff, revision: string, deps: RepairDependencies, inspectOnly = false) {
  const conflict = (): RepairHandoff => ({ assignment, status: "identity-conflict", checkpoint: null, attempts: [] });
  const existing = await childRecord(assignment.id);
  let current = existing ? await inspectRepair(assignment.id) : null;
  if (current && current.selection !== assignment.selection) return { receipt: conflict(), reused: false };
  const reused = current?.status === "completed";
  if (!inspectOnly) {
    if (current?.status === "running") throw new Error("Repair worker is still live.");
    if (!current) current = await startRepair(assignment.detectionId, assignment.selection, deps);
    else if (!reused) current = await resumeRepair(assignment.id, deps);
  }
  const committed = await childRecord(assignment.id);
  const stored = committed && readRecord(assignment.id, committed).state;
  const binding = stored?.detection;
  if (!current || current.status !== "completed" || !current.checkpoint || current.detectionId !== detection.id ||
      binding?.evidenceHash !== detection.evidenceHash || binding.revision !== revision ||
      current.categories.length !== assignment.categories.length || current.categories.some(row => !assignment.categories.includes(row.category))) {
    throw new Error("Repair did not complete with the planned evidence binding.");
  }
  for (const category of assignment.categories) {
    if (stored?.bindings[category]?.hash !== (await deps.readSource(category, revision)).hash) throw new Error("Repair source binding mismatch.");
  }
  const receipt: RepairHandoff = { assignment, status: "completed", checkpoint: current.checkpoint.id,
    attempts: current.categories.map(({ category, proposalId, attempts }) => ({ category, proposalId,
      statuses: attempts.map(attempt => attempt.status === "rejected" ? attempt.reason : attempt.status) })) };
  return { receipt, reused };
}

export async function verify(repairId: string, inspectOnly = false, beforeRun?: (id: string) => Promise<void>) {
  const material = await readMaterial(repairId);
  const plan = planFor(material);
  await beforeRun?.(plan.id);
  const existing = await childRecord(plan.id);
  let current = existing ? await inspectVerification(plan.id) : null;
  const reused = current?.status === "completed";
  if (!inspectOnly) {
    if (current?.status === "running") throw new Error("Verification worker is still live.");
    if (!current) current = await startVerification(repairId);
    else if (!reused) current = await resumeVerification(plan.id);
  }
  if (!current || current.status !== "completed" || !current.report || !current.checkpoint ||
      fingerprint("campaign-verification", current.manifest) !== fingerprint("campaign-verification", plan.manifest)) throw new Error("Verification binding mismatch.");
  const receipt: VerificationHandoff = { id: plan.id, repairId, checkpoint: current.checkpoint.id, report: current.report };
  return { receipt, reused };
}
