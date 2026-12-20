import { childRecord, detectionReceipt } from "../campaign/children.js";
import type { Controls, Dependencies } from "../campaign/service.js";
import type { ModelResponse } from "../repair/service.js";
import type { LiveWatchOwner } from "../repair/live-admission.js";
import { inspectCampaign, resumeCampaign, startCampaign } from "../campaign/service.js";
import { fingerprint, sweepOptions } from "../orchestration/job.js";
import { generateScenarios } from "../temporal/generator.js";
import type { Scenario } from "../temporal/scenario.js";
import { ledgerId, readRecoveryLedger, release, reserve } from "../supervisor/ledger.js";
import { observe, type Job } from "../supervisor/jobs.js";
import { ownerAlive } from "../orchestration/store.js";
import { partitions } from "../campaign/plan.js";
import type { Scheduled } from "./plan.js";
import type { Campaign, Receipt } from "./store.js";

export function semanticId({ category, timeZone, simulatedAt, input }: Scenario) {
  return fingerprint("night-watch-scenario-input", { category, timeZone, simulatedAt, input });
}

export async function existingCampaign(task: Scheduled) {
  return task.campaignId && await childRecord(task.campaignId) ? inspectCampaign(task.campaignId) : null;
}

/** Reuse the supervisor's atomic retry lease and termination safeguards, not its offline worker adapter. */
async function claimChild(kind: Job["kind"], id: string, uncertain: () => boolean) {
  const job: Job = { kind, id };
  const ledger = readRecoveryLedger(await childRecord(ledgerId(job)), job);
  if (ledger.uncertain || (ledger.owner !== null && ownerAlive(ledger.owner))) throw new Error("Supervisor cannot confirm the child is available.");
  const disposition = (await observe(job)).disposition;
  if (disposition === "completed") return async () => {};
  if (["active", "permanent-failure", "workflow-exhausted"].includes(disposition)) throw new Error("Child cannot safely be restarted.");
  const claim = await reserve(job);
  if (claim.kind !== "reserved") throw new Error("Child recovery lease unavailable.");
  return async () => release(job, claim.attempts, kind === "repair" && uncertain());
}

export async function invokeCampaign(task: Scheduled, deps: Dependencies, existing: Campaign | null, onUncertain: () => Promise<void>, signal?: AbortSignal, liveWatch?: LiveWatchOwner) {
  if (!task.campaign || !task.campaignId) throw new Error("Campaign association missing.");
  let uncertain = false;
  const selected: Dependencies = { readSource: deps.readSource };
  if (task.campaign.mode !== "offline" && deps.provider) {
    const provider = deps.provider;
    selected.provider = { mode: provider.mode, invoke: async (prompt, binding) => {
      let response: ModelResponse;
      try { response = await provider.invoke(prompt, binding); } catch { response = { ok: false, reason: "launch-failed" }; }
      // The native adapter can return these before its child emits close; do not dispatch another request.
      if (provider.mode === "live" ? response.termination !== "confirmed" :
        !response.ok && ["timeout", "output-limit", "launch-failed"].includes(response.reason)) {
        uncertain = true;
        await onUncertain();
      }
      return response;
    } };
  }
  const controls: Controls = { claimChild: (kind, id) => claimChild(kind, id, () => uncertain), signal, liveWatch, allowProvider: () => !uncertain };
  return existing ? resumeCampaign(task.campaignId, selected, controls) : startCampaign(task.campaign, selected, controls);
}

export async function receipt(task: Scheduled, report: Campaign): Promise<Receipt> {
  if (!task.campaign || task.campaignId !== report.campaignId || task.campaign.revision !== report.sourceRevision ||
      fingerprint("night-watch-config", task.campaign) !== fingerprint("night-watch-config", report.configuration)) throw new Error("Campaign association mismatch.");
  const plan = partitions(task.campaign);
  const scenarios: string[] = [];
  const mapped = new Map<string, string>();
  for (const [index, child] of report.completedPartitions.entries()) {
    const committed = await detectionReceipt(plan[index]);
    if (child.id !== committed.id || child.evidenceHash !== committed.evidenceHash || child.checkpoint !== committed.checkpoint) throw new Error("Detection receipt changed.");
    for (const scenario of generateScenarios(sweepOptions(plan[index].spec))) {
      const id = semanticId(scenario);
      scenarios.push(id);
      mapped.set(scenario.id, id);
    }
  }
  const { reproductions, ...coverage } = report.coverage;
  return { checkpoint: report.checkpoint, coverage, scenarios, reproductions: reproductions.map(row => {
    const key = mapped.get(row.scenarioId);
    if (!key) throw new Error("Reproduction lacks a bound semantic input.");
    return { semanticId: key, category: row.category, fingerprint: row.fingerprint, detectionId: row.detectionId };
  }), repairs: report.repairs, verification: report.verification, provider: report.provider,
    detection: report.completedPartitions.map(({ id, checkpoint, attempts }) => ({ id, checkpoint, attempts })),
    recovery: report.recovery, reconciled: report.reconciled };
}
