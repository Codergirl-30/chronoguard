import { createHash } from "node:crypto";
import { compareCodeUnits } from "./order.js";
import type { Category, Outcome, Scenario, ScenarioDraft } from "./scenario.js";

/** Canonical JSON for the evidence schema: sorted object keys, ordered arrays, no silent coercion. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "string" || typeof value === "boolean" ||
      (typeof value === "number" && Number.isFinite(value))) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${Array.from(value, item => canonicalJson(item)).join(",")}]`;
  if (typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype) {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort(compareCodeUnits).map(key => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
  }
  throw new TypeError("Evidence must be plain JSON data.");
}

function digest(domain: string, value: unknown): string {
  return createHash("sha256").update(`${domain}\n${canonicalJson(value)}`, "utf8").digest("hex");
}

export function identifyScenario(seed: number, draft: ScenarioDraft): Scenario {
  return { ...draft, seed, id: digest("chronoguard/scenario/v1", { seed, draft }) };
}

export type FailureResult =
  | { readonly status: "mismatch"; readonly expected: Outcome; readonly actual: Outcome }
  | { readonly status: "execution-error"; readonly expected: Outcome | null; readonly actual: null;
      readonly stage: "oracle" | "fixture"; readonly errorKind: string };

export type FailureEvidence = FailureResult & {
  readonly scenario: Scenario;
  readonly fingerprint: string;
};
export interface FailureGroup {
  readonly fingerprint: string;
  readonly category: Category;
  readonly rule: string;
  readonly reproductions: readonly FailureEvidence[];
}

export const CONTRACTS: Readonly<Record<Category, string>> = {
  billing: "utc-monthly-renewal",
  scheduler: "daily-local-wall-time",
  auth: "exclusive-session-expiry"
};

export function recordFailure(scenario: Scenario, result: FailureResult): FailureEvidence {
  return { ...result, scenario, fingerprint: digest("chronoguard/reproduction/v1", { scenarioId: scenario.id, result }) };
}

/** Group by violated contract (or error stage/kind), not by a claimed root cause. */
export function groupFailures(failures: readonly FailureEvidence[]): FailureGroup[] {
  const groups = new Map<string, Omit<FailureGroup, "reproductions"> & { reproductions: Map<string, FailureEvidence> }>();
  for (const failure of failures) {
    const category = failure.scenario.category;
    const rule = failure.status === "mismatch" ? CONTRACTS[category] : `${failure.stage}:${failure.errorKind}`;
    const fingerprint = digest("chronoguard/group/v1", { category, status: failure.status, rule });
    const group = groups.get(fingerprint) ?? { fingerprint, category, rule, reproductions: new Map() };
    group.reproductions.set(failure.fingerprint, failure);
    groups.set(fingerprint, group);
  }
  return [...groups.values()].map(group => ({ ...group, reproductions: [...group.reproductions.values()] }));
}
