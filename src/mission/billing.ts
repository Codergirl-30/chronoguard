import { fingerprint } from "../orchestration/job.js";
import { monthlyRenewalAt } from "../playground/billing.js";
import { evaluateOracle } from "../temporal/oracle.js";
import type { Scenario } from "../temporal/scenario.js";

export const probes = ["leap-february", "non-leap-century", "year-rollover"] as const;
export const rules = ["clamp-target-month", "roll-over", "always-day-28"] as const;
export type Probe = typeof probes[number];
export type Rule = typeof rules[number];
export type BillingCase = { startedAt: string; months: number };
const at = (date: string, months = 1): BillingCase => ({ startedAt: `${date}T13:47:59.123Z`, months });
const baselineCases = [at("2027-01-31"), at("2027-01-15")];
const probeCases: Record<Probe, BillingCase[]> = {
  "leap-february": [at("2028-01-31"), at("2028-01-29"), at("2028-01-15")],
  "non-leap-century": [at("2099-12-31", 2), at("2100-01-28"), at("2100-01-15")],
  "year-rollover": [at("2027-12-31", 2), at("2027-12-15", 2), at("2027-08-31", 5)]
};

function check(input: BillingCase) {
  const id = fingerprint("mission-billing-case", input);
  const scenario: Scenario = { id, seed: 0, category: "billing", timeZone: "UTC", simulatedAt: input.startedAt,
    input: { startedAt: input.startedAt, monthsFromStart: input.months } };
  const result = evaluateOracle(scenario);
  if (result.status !== "supported" || typeof result.expected !== "string") throw new Error("Unsupported mission case.");
  return { ...input, id, expected: result.expected,
    actual: monthlyRenewalAt({ startedAt: new Date(input.startedAt) }, input.months).toISOString() };
}
export const baseline = () => baselineCases.map(check);
export const investigate = (probe: Probe) => probeCases[probe].map(check);

// Only these reviewed operations exist. A model cannot supply JavaScript or extend the rule set.
function proposed(input: BillingCase, rule: Rule): string {
  const date = new Date(input.startedAt);
  if (rule === "roll-over") return monthlyRenewalAt({ startedAt: date }, input.months).toISOString();
  const anchorDay = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + input.months);
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(anchorDay, rule === "always-day-28" ? 28 : lastDay));
  return date.toISOString();
}

function holdout() {
  const cases: BillingCase[] = [];
  for (const year of [2028, 2099, 2100, 2399, 2400]) {
    for (const month of [1, 3, 8, 12]) {
      for (const day of [1, 15, 28, 29, 30, 31]) {
        for (const months of [1, 2, 6, 12, 120]) {
          cases.push(at(`${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`, months));
        }
      }
    }
  }
  return cases;
}

export function verifyRule(rule: Rule, probe: Probe) {
  const known = [...baselineCases, ...probeCases[probe]];
  const unique = new Map([...known, ...holdout()].map(input => [fingerprint("mission-billing-case", input), input]));
  const rows = [...unique.values()].map(input => {
    const row = check(input);
    return { ...row, candidate: proposed(row, rule) };
  });
  const failures = rows.filter(row => row.candidate !== row.expected);
  const reproduced = rows.filter(row => row.actual !== row.expected).length;
  const controls = rows.length - reproduced;
  return { rule, verdict: failures.length === 0 && reproduced > 0 && controls > 0 ? "verified" : "rejected",
    cases: rows.length, heldOut: rows.length - known.length, reproduced, controls, failures: failures.length,
    firstFailure: failures[0] ?? null, evidence: fingerprint("mission-billing-verification", rows) } as const;
}
