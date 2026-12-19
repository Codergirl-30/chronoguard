import { join } from "node:path";
import type { AgentWorkflowCheckpoint, WorkflowRunRecord } from "@future-agi/omega-core";
import { reportReference } from "../orchestration/job.js";
import { inspectWatch } from "../night-watch/report.js";
import { qualityForRevision } from "../quality/store.js";
import { ownerAlive, unpackRecord } from "../orchestration/store.js";
import { REPO_ROOT } from "../repair/native.js";
import { CATEGORIES, readRegular, sha256, TARGET } from "../repair/source.js";
import { readRecord } from "../repair/store.js";
import { ledgerId, readRecoveryLedger, RETRY_LIMIT } from "../supervisor/ledger.js";
import type { Job } from "../supervisor/jobs.js";
import { CONTRACTS, identifyScenario, recordFailure } from "../temporal/evidence.js";
import { DEFAULT_ZONES, parseInstant, type Category, type Scenario } from "../temporal/scenario.js";
import { readVerificationRecord, verificationView } from "../verification/workflow.js";
import { idPattern, snapshot, Unavailable } from "./snapshot.js";

export interface Selection { detection: string; repair?: string; verification?: string; watch?: string }
export type Reader = (id: string) => Promise<WorkflowRunRecord>;
const safeId = (value: string) => typeof value === "string" && idPattern.test(value);
function instant(value: string) {
  if (typeof value !== "string" || parseInstant(value) === undefined) throw new Error("Invalid evidence timestamp.");
  return value;
}
function safeScenario(s: Scenario) {
  if (!s || !CATEGORIES.includes(s.category) || !(DEFAULT_ZONES as readonly string[]).includes(s.timeZone) ||
      !Number.isInteger(s.seed) || s.seed < 0 || s.seed > 0xffff_ffff) throw new Error("Invalid scenario.");
  const common = { simulatedAt: instant(s.simulatedAt) };
  let scenario: Scenario;
  if (s.category === "auth" && s.timeZone === "UTC") scenario = identifyScenario(s.seed, { ...common, category: "auth", timeZone: "UTC", input: { expiresAt: instant(s.input.expiresAt) } });
  else if (s.category === "scheduler") scenario = identifyScenario(s.seed, { ...common, category: "scheduler", timeZone: s.timeZone, input: { lastRunAt: instant(s.input.lastRunAt) } });
  else if (s.category === "billing" && s.timeZone === "UTC" && Number.isInteger(s.input.monthsFromStart) && s.input.monthsFromStart >= 1 && s.input.monthsFromStart <= 120) {
    scenario = identifyScenario(s.seed, { ...common, category: "billing", timeZone: "UTC", input: { startedAt: instant(s.input.startedAt), monthsFromStart: s.input.monthsFromStart } });
  } else throw new Error("Invalid scenario input.");
  if (scenario.id !== s.id) throw new Error("Scenario fingerprint mismatch.");
  return scenario;
}
function text(value: unknown, max: number): string {
  if (typeof value !== "string" || Buffer.byteLength(value) > max) throw new Error("Invalid proposal text.");
  // Reject clear secret/host-path forms rather than sending raw diagnostics or machine paths.
  if (/(?:[a-z]:[\\/]|\/(?:Users|home|private|tmp|var)\/|\\\\[\w.]+\\|-----BEGIN|(?:password|api[_ -]?key|token|authorization)\s*[:=]|\b(?:sk-[\w-]{12,}|gh[pousr]_[\w]{15,}))/i.test(value)) return "[Withheld: text resembles a secret or local filesystem path.]";
  return value;
}
function count(value: number, limit = 5000) {
  if (!Number.isInteger(value) || value < 0 || value > limit) throw new Error("Invalid evidence count.");
  return value;
}
function step(value: string) {
  if (typeof value !== "string" || !/^[\w-]{1,100}$/.test(value)) throw new Error("Invalid checkpoint field.");
  return value;
}
function watch(job: Job, record: WorkflowRunRecord, phase: string, runs: number, batches: number, checkpoint: AgentWorkflowCheckpoint | null, owner: number | null = null) {
  const status = phase === "running" && owner !== null && !ownerAlive(owner) ? "interrupted" : phase;
  return { ...job, status, runs: count(runs), batches: count(batches), startedAt: instant(record.startedAt),
    endedAt: status === "completed" || status === "failed" ? instant(record.endedAt) : null,
    checkpoint: checkpoint ? { id: step(checkpoint.id), time: instant(checkpoint.createdAt), phase: step(checkpoint.phase),
      done: checkpoint.completedNodeIds.map(step), next: checkpoint.nextNodeIds.map(step) } : null };
}

async function accounting(job: Job, read: Reader) {
  try {
    const state = readRecoveryLedger(await read(ledgerId(job)), job);
    return { attempts: state.attempts, limit: RETRY_LIMIT, uncertain: state.uncertain, available: true };
  } catch (error) { return { available: false, message: error instanceof Unavailable ? "No readable supervisor accounting snapshot." : "Supervisor accounting failed integrity checks." }; }
}

export async function loadDashboard(selection: Selection, read: Reader = snapshot) {
  for (const id of [selection.detection, selection.repair, selection.verification, selection.watch]) {
    if (id !== undefined && !safeId(id)) throw new Error("Invalid selection.");
  }
  const notices: string[] = [];
  const record = await read(selection.detection);
  const { state, checkpoint } = unpackRecord(selection.detection, record);
  const summary = state.report?.summary ?? null;
  const hash = state.report ? reportReference(selection.detection, state.report).evidenceFingerprint : null;
  if (summary) {
    for (const key of ["totalScenarios", "passedScenarios", "failedScenarios", "unsupportedScenarios", "executionErrors"] as const) count(summary[key]);
    if (summary.totalScenarios !== summary.passedScenarios + summary.failedScenarios + summary.unsupportedScenarios + summary.executionErrors) throw new Error("Detection totals mismatch.");
  }
  const evidence = (state.report?.failureGroups ?? []).flatMap(group => group.reproductions.flatMap(item => {
    if (item.status !== "mismatch") return [];
    const scenario = safeScenario(item.scenario);
    if (group.category !== scenario.category || group.rule !== CONTRACTS[scenario.category]) throw new Error("Detection category mismatch.");
    const outcome = (value: string | boolean) => {
      if (scenario.category !== "auth") return instant(value as string);
      if (typeof value !== "boolean") throw new Error("Invalid authentication outcome.");
      return value;
    };
    const clean = recordFailure(scenario, { status: "mismatch", expected: outcome(item.expected), actual: outcome(item.actual) });
    if (clean.fingerprint !== item.fingerprint || clean.expected === clean.actual) throw new Error("Reproduction fingerprint mismatch.");
    return [{ scenario, fingerprint: clean.fingerprint, expected: clean.expected, actual: clean.actual }];
  }));
  if (new Set(evidence.map(item => item.fingerprint)).size !== evidence.length || evidence.length > (summary?.failedScenarios ?? 0)) throw new Error("Invalid reproduction inventory.");
  const detectionWatch = watch({ kind: "detection", id: selection.detection }, record, state.status, state.attempts, state.batches.length, checkpoint, state.ownerPid);
  const trail = [detectionWatch];
  const repair = await (async () => {
    if (!selection.repair) { notices.push("No repair job selected."); return null; }
    try {
      const raw = await read(selection.repair);
      const saved = readRecord(selection.repair, raw);
      if (!hash || saved.state.detectionId !== selection.detection || saved.state.detection?.evidenceHash !== hash || saved.state.detection.revision !== state.spec.sourceRevision) throw new Error("Repair binding mismatch.");
      const proposals = await Promise.all(CATEGORIES.flatMap(category => saved.state.attempts[category].flatMap(item => item.status === "pending-verification" ? [async () => {
        const p = item.proposal;
        let original: string | null = null;
        try {
          const bytes = await readRegular(join(REPO_ROOT, TARGET[category]), 8192, "100644");
          if (sha256(bytes) === p.originalSourceSha256) original = text(new TextDecoder("utf-8", { fatal: true }).decode(bytes), 8192);
        } catch { /* do not disclose a path or substitute a non-matching original */ }
        return { id: p.proposalId, category, target: TARGET[category], originalHash: p.originalSourceSha256, candidateHash: sha256(p.replacementSource),
          original, replacement: text(p.replacementSource, 8192), cause: text(p.rootCause, 1200), explanation: text(p.repairExplanation, 1200) };
      }] : [])).map(load => load()));
      const entry = watch({ kind: "repair", id: selection.repair }, raw, saved.state.phase, saved.state.runs, 0, saved.checkpoint, saved.state.owner);
      trail.push(entry);
      return { id: selection.repair, status: entry.status, proposals };
    } catch (error) { notices.push(error instanceof Unavailable ? "Repair snapshot unavailable." : "Repair damaged or not bound to this detection report."); return null; }
  })();
  const verification = await (async () => {
    if (!selection.verification) { notices.push("No verification job selected."); return null; }
    try {
      const raw = await read(selection.verification);
      const saved = readVerificationRecord(selection.verification, raw);
      const view = verificationView(selection.verification, saved);
      const manifest = view.manifest;
      const p = repair?.proposals.find(item => item.category === "auth" && item.id === manifest.proposalId);
      if (!p || manifest.repairId !== repair?.id || manifest.detectionId !== selection.detection || manifest.detectionHash !== hash ||
          manifest.revision !== state.spec.sourceRevision || manifest.originalHash !== p.originalHash || manifest.candidateHash !== p.candidateHash ||
          manifest.policy !== "auth-expression-v1" || !safeId(manifest.planHash)) throw new Error("Verification binding mismatch.");
      const seen = { replay: new Set<string>(), detection: new Set<string>() };
      const controls: { label: string; expected: boolean; original: boolean; candidate: boolean }[] = [];
      const coverage = { controls: 0, replay: 0, detection: 0, sweep: 0, overlap: 0 };
      for (const receipt of view.receipts) {
        const group = receipt.stage === "controls" ? "controls" : /^replay(?:-\d+)?$/.test(receipt.stage) ? "replay" :
          /^detection-\d+$/.test(receipt.stage) ? "detection" : /^sweep-[012]$/.test(receipt.stage) ? "sweep" : null;
        if (!group) throw new Error("Unknown verification stratum.");
        for (const result of receipt.results) {
          const s = safeScenario(result.scenario);
          if (s.category !== "auth" || !["unsupported", "failed", "passed"].includes(result.status)) throw new Error("Invalid verification result.");
          if (group === "detection" || group === "replay") seen[group].add(s.id);
          if (result.status === "unsupported") continue;
          if (typeof result.expected !== "boolean" || typeof result.baseline !== "boolean" || typeof result.actual !== "boolean") throw new Error("Invalid control result.");
          coverage[group]++;
          if (group === "controls") {
            const delta = Date.parse(s.simulatedAt) - Date.parse(s.input.expiresAt);
            if (![-1, 0, 1].includes(delta)) throw new Error("Invalid control boundary.");
            controls.push({ label: delta < 0 ? "1 ms before expiry" : delta === 0 ? "Exact expiry" : "1 ms after expiry", expected: result.expected, original: result.baseline, candidate: result.actual });
          }
        }
      }
      coverage.overlap = [...seen.replay].filter(id => seen.detection.has(id)).length;
      const report = view.report;
      if (report) {
        for (const key of ["planned", "passed", "failed", "unsupported", "notRun"] as const) count(report[key]);
        if (report.planned !== report.passed + report.failed + report.unsupported + report.notRun ||
            !["passed", "failed", "unsupported", "inconclusive"].includes(report.verdict)) throw new Error("Verification totals mismatch.");
      }
      trail.push(watch({ kind: "verification", id: selection.verification }, raw, saved.state.phase, saved.state.runs, view.receipts.length, saved.checkpoint, saved.state.owner));
      return { id: selection.verification, status: view.status, policy: manifest.policy, coverage, controls, replayAvailable: count(manifest.replayAvailable),
        report: report ? { verdict: report.verdict, planned: report.planned, passed: report.passed, failed: report.failed, unsupported: report.unsupported, notRun: report.notRun } : null };
    } catch (error) { notices.push(error instanceof Unavailable ? "Verification snapshot unavailable." : "Verification damaged or not bound to the selected proposal."); return null; }
  })();
  let nightWatch = null;
  if (selection.watch) {
    try {
      const report = await inspectWatch(selection.watch);
      if (report.revision !== state.spec.sourceRevision) throw new Error("Unrelated watch revision.");
      nightWatch = report;
    } catch { notices.push("Night Watch report unavailable or not bound to the selected revision."); }
  }
  return { schemaVersion: 1, selection, nightWatch, revision: state.spec.sourceRevision, range: { from: state.spec.from, to: state.spec.to, reference: state.spec.referenceDate },
    seed: state.spec.seed, summary: summary ? { totalScenarios: summary.totalScenarios, passedScenarios: summary.passedScenarios, failedScenarios: summary.failedScenarios,
      executionErrors: summary.executionErrors, unsupportedScenarios: summary.unsupportedScenarios } : null,
    categories: CATEGORIES.map(category => ({ category, count: evidence.filter(item => item.scenario.category === category).length })),
    evidence: evidence.sort((a, b) => a.scenario.simulatedAt.localeCompare(b.scenario.simulatedAt) || a.fingerprint.localeCompare(b.fingerprint)),
    qualityEvidence: { sonarQube: await qualityForRevision(state.spec.sourceRevision) },
    repair, verification, notices, trail: await Promise.all(trail.map(async entry => ({ ...entry, accounting: await accounting({ kind: entry.kind, id: entry.id }, read) }))) };
}
