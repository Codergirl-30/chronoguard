import { checkedSpec, fingerprint, jobIdFor, type JobSpec } from "../orchestration/job.js";
import { isCategory, CATEGORIES, validRevision } from "../repair/source.js";
import { repairId } from "../repair/store.js";
import type { Category } from "../temporal/scenario.js";
import type { DetectionReport } from "../temporal/detector.js";

export interface CampaignConfig {
  revision: string;
  mode: "offline" | "mock" | "live";
  requestBudget: number;
  firstYear: number;
  years: number;
  seed: number;
  limit: number;
  /** Optional bounded window and identity scope for scheduled investigations. */
  window?: Pick<JobSpec, "from" | "to" | "referenceDate">;
  scope?: string;
}
export interface Partition { id: string; spec: JobSpec }
export interface EvidenceRef { category: Category; scenarioId: string; fingerprint: string }
export interface DetectionHandoff {
  id: string; checkpoint: string; evidenceHash: string;
  attempts: number; coverage: string[]; summary: DetectionReport["summary"]; evidence: EvidenceRef[];
}
export interface RepairAssignment { id: string; detectionId: string; selection: Category | null; categories: Category[] }
export const MAX_YEARS = 12;
export const MAX_REQUESTS = 6;

export function normalize(config: CampaignConfig): CampaignConfig {
  const { revision, mode, requestBudget, firstYear, years, seed, limit, window, scope } = config;
  if (typeof revision !== "string" || !validRevision(revision) || !["offline", "mock", "live"].includes(mode) ||
      !Number.isInteger(requestBudget) || (mode === "offline" ? requestBudget !== 0 : requestBudget < 1 || requestBudget > MAX_REQUESTS) ||
      !Number.isInteger(firstYear) || firstYear < 2000 || !Number.isInteger(years) || years < 1 || years > MAX_YEARS || firstYear + years > 2100) {
    throw new Error("Invalid campaign configuration or provider budget.");
  }
  if (scope !== undefined && (typeof scope !== "string" || !/^[a-f0-9]{64}$/.test(scope))) throw new Error("Invalid campaign scope.");
  if (window !== undefined && (!window || years !== 1 || typeof window.from !== "string" || !window.from.startsWith(`${firstYear}-`))) throw new Error("Invalid campaign window.");
  const dates = window ? { from: window.from, to: window.to, referenceDate: window.referenceDate } : undefined;
  checkedSpec({ sourceRevision: revision, seed, limit, batchSize: 50, ...(dates ?? { from: `${firstYear}-01-01`, to: `${firstYear}-12-31`, referenceDate: `${firstYear}-06-15` }) });
  return { revision, mode, requestBudget, firstYear, years, seed, limit, ...(dates ? { window: dates } : {}), ...(scope ? { scope } : {}) };
}

export const campaignId = (config: CampaignConfig) => fingerprint("campaign-v1", normalize(config));
export function partitions(config: CampaignConfig): Partition[] {
  return Array.from({ length: config.years }, (_, index) => {
    const year = config.firstYear + index;
    const spec = checkedSpec({ sourceRevision: config.revision, seed: config.seed, limit: config.limit, batchSize: 50,
      ...(config.window ?? { from: `${year}-01-01`, to: `${year}-12-31`, referenceDate: `${year}-06-15` }) });
    return { id: jobIdFor(spec), spec };
  });
}

/** Prefer one full repair on the best-covered partition, then assign only uncovered categories to distinct jobs. */
export function eligibility(rows: readonly DetectionHandoff[]): RepairAssignment[] {
  const candidates = rows.map(row => ({ row, categories: CATEGORIES.filter(category => row.evidence.some(item => item.category === category)) }));
  const best = [...candidates].sort((a, b) => b.categories.length - a.categories.length)[0];
  if (!best?.categories.length) return [];
  const assignments: RepairAssignment[] = [{ id: repairId(best.row.id), detectionId: best.row.id, selection: null, categories: best.categories }];
  for (const category of CATEGORIES.filter(key => !best.categories.includes(key))) {
    const next = candidates.find(({ row, categories }) => categories.includes(category) && !assignments.some(assignment => assignment.detectionId === row.id));
    if (next) assignments.push({ id: repairId(next.row.id), detectionId: next.row.id, selection: category, categories: [category] });
  }
  return assignments;
}

export function consolidate(rows: readonly DetectionHandoff[]) {
  const coverage = new Set<string>();
  const totals = { passing: 0, mismatches: 0, unsupported: 0, executionErrors: 0 };
  const uniqueEvidence = new Map<string, EvidenceRef & { detectionId: string; evidenceHash: string }>();
  for (const row of rows) {
    const { totalScenarios, passedScenarios, failedScenarios, unsupportedScenarios, executionErrors } = row.summary;
    if (row.coverage.length !== totalScenarios || totalScenarios !== passedScenarios + failedScenarios + unsupportedScenarios + executionErrors) {
      throw new Error("Inconsistent partition coverage.");
    }
    for (const id of row.coverage) {
      if (coverage.has(id)) throw new Error("Overlapping campaign partitions.");
      coverage.add(id);
    }
    totals.passing += passedScenarios;
    totals.mismatches += failedScenarios;
    totals.unsupported += unsupportedScenarios;
    totals.executionErrors += executionErrors;
    for (const item of row.evidence) {
      if (!isCategory(item.category) || !coverage.has(item.scenarioId)) throw new Error("Unbound mismatch evidence.");
      if (!uniqueEvidence.has(item.fingerprint)) uniqueEvidence.set(item.fingerprint, { ...item, detectionId: row.id, evidenceHash: row.evidenceHash });
    }
  }
  return { uniqueScenarios: coverage.size, ...totals, categories: CATEGORIES.filter(category => [...uniqueEvidence.values()].some(item => item.category === category)),
    reproductions: [...uniqueEvidence.values()] };
}
