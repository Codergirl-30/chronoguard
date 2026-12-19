import { createHash } from "node:crypto";
import type { DetectionReport } from "../temporal/detector.js";
import { canonicalJson, groupFailures } from "../temporal/evidence.js";
import type { SweepOptions } from "../temporal/generator.js";
import { DAY_MS, MAX_RANGE_DAYS, parseSweepDate } from "../temporal/scenario.js";

export const MAX_JOB_SCENARIOS = 1_000;
export const MAX_ATTEMPTS = 10;
export const JOB_VERSION = 1;

export interface JobSpec {
  readonly seed: number;
  readonly from: string;
  readonly to: string;
  readonly referenceDate: string;
  readonly sourceRevision: string;
  readonly limit: number;
  readonly batchSize: number;
}

export type JobStatus = "running" | "completed" | "interrupted" | "failed";
export interface ScenarioPlan { readonly count: number; readonly fingerprint: string }
export interface BatchReceipt {
  readonly id: string;
  readonly index: number;
  readonly scenarioIds: readonly string[];
  readonly report: DetectionReport;
}
export interface JobState {
  readonly spec: JobSpec;
  readonly status: JobStatus;
  readonly attempts: number;
  readonly ownerPid: number | null;
  readonly plan: ScenarioPlan | null;
  readonly batches: readonly BatchReceipt[];
  readonly report: DetectionReport | null;
  readonly failure: "omega-failed" | "runner-aborted" | null;
  readonly timezoneVersion: string;
}

export function fingerprint(domain: string, value: unknown): string {
  return createHash("sha256").update(`chronoguard/${domain}/v${JOB_VERSION}\n${canonicalJson(value)}`).digest("hex");
}

export function checkedSpec(input: JobSpec): JobSpec {
  const { seed, from, to, referenceDate, sourceRevision, limit, batchSize } = input;
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffff_ffff) throw new RangeError("seed must be a uint32.");
  const start = parseSweepDate(from, "from"), end = parseSweepDate(to, "to");
  const reference = parseSweepDate(referenceDate, "reference");
  if (end < start || (end - start) / DAY_MS + 1 > MAX_RANGE_DAYS || reference < start || reference > end) {
    throw new RangeError(`The range must span 1–${MAX_RANGE_DAYS} days and contain the reference date.`);
  }
  if (typeof sourceRevision !== "string" || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sourceRevision)) {
    throw new RangeError("revision must be a full lowercase Git object ID (40 or 64 hex digits).");
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_JOB_SCENARIOS) throw new RangeError(`limit must be 1–${MAX_JOB_SCENARIOS}.`);
  if (!Number.isInteger(batchSize) || batchSize < 10 || batchSize > 100) throw new RangeError("batch-size must be 10–100.");
  return { seed, from, to, referenceDate, sourceRevision, limit, batchSize };
}

export function jobIdFor(spec: JobSpec): string {
  return fingerprint("job", checkedSpec(spec));
}

export function sweepOptions(spec: JobSpec): SweepOptions {
  return { seed: spec.seed, from: spec.from, to: spec.to, referenceDate: spec.referenceDate, limit: spec.limit };
}

export function reportReference(jobId: string, report: DetectionReport) {
  return { jobId, summary: { ...report.summary }, evidenceFingerprint: fingerprint("report", report) };
}

export function batchIdFor(jobId: string, index: number, scenarioIds: readonly string[]): string {
  return fingerprint("batch", { jobId, index, scenarioIds });
}

/** Combine per-batch evidence in scenario order, applying the Phase 2 deduplication rules. */
export function aggregateBatches(batches: readonly BatchReceipt[]): DetectionReport {
  const summary = { totalScenarios: 0, passedScenarios: 0, failedScenarios: 0, executionErrors: 0, unsupportedScenarios: 0 };
  for (const { report } of batches) {
    for (const key of Object.keys(summary) as (keyof typeof summary)[]) summary[key] += report.summary[key];
  }
  return {
    summary,
    failureGroups: groupFailures(batches.flatMap(batch => batch.report.failureGroups.flatMap(group => group.reproductions))),
    unsupported: batches.flatMap(batch => batch.report.unsupported)
  };
}
