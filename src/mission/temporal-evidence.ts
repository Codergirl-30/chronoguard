import { fingerprint } from "../orchestration/job.js";
import { availableAt, dailyOccurrence, expiry, lordHoweOccurrences, renewal } from "../playground/temporal-reliability.js";
import { citations as isoSources, reproduceIsoWeek, verifyIsoWeek } from "./iso-week-evidence.js";

export const temporalSources = [
  { project: "OpenMeter", issue: "https://github.com/openmeterio/openmeter/pull/3224", documentation: "https://docs.stripe.com/billing/subscriptions/billing-cycle" },
  { project: "Flexprice billing timezone context", issue: "https://github.com/flexprice/flexprice/pull/2043", documentation: "https://pkg.go.dev/time#Time.AddDate" },
  { project: "Flexprice credit expiry", issue: "https://github.com/flexprice/flexprice/pull/2671", documentation: "https://pkg.go.dev/time#Time.AddDate" },
  ...isoSources
] as const;

// Literal expected dates from the documented contracts plus independent boundary controls.
const billing = [
  ["2025-01-31T00:00:00.000Z", 2, "2025-03-31T00:00:00.000Z"],
  ["2024-01-31T12:34:56.789Z", 1, "2024-02-29T12:34:56.789Z"],
  ["2024-01-31T12:34:56.789Z", 2, "2024-03-31T12:34:56.789Z"],
  ["2025-01-30T12:00:00.000Z", 3, "2025-04-30T12:00:00.000Z"],
  ["2025-12-15T12:00:00.000Z", 2, "2026-02-15T12:00:00.000Z"],
  ["2099-12-31T00:00:00.000Z", 3, "2100-03-31T00:00:00.000Z"],
  ["2399-12-31T00:00:00.000Z", 2, "2400-02-29T00:00:00.000Z"]
] as const;
const expirations = [
  ["Kolkata monthly grant", "2026-02-28T18:30:00.000Z", 1, "month", "Asia/Kolkata", "2026-03-31T18:30:00.000Z"],
  ["New York spring grant", "2026-03-07T05:00:00.000Z", 7, "day", "America/New_York", "2026-03-14T04:00:00.000Z"],
  ["New York autumn grant", "2026-10-31T04:00:00.000Z", 7, "day", "America/New_York", "2026-11-07T05:00:00.000Z"],
  ["UTC elapsed control", "2026-03-07T00:00:00.000Z", 7, "day", "UTC", "2026-03-14T00:00:00.000Z"],
  ["New York nonexistent target", "2026-03-07T07:30:00.000Z", 1, "day", "America/New_York", null],
  ["New York ambiguous target", "2026-10-31T05:30:00.000Z", 1, "day", "America/New_York", null]
] as const;

export const lordHoweSources = [{ project: "cron-parser", issue: "https://github.com/harrisiirak/cron-parser/issues/488",
  documentation: "https://pkg.go.dev/time#Time.AddDate" }] as const;

type Row = { input: string; expected: string | null; actual: string | null };

export function checkLordHowe(candidate: boolean) {
  const date = "2026-10-03T";
  const utc = (clock: string) => `${date}${clock}:00.000Z`;
  const cases = [
    ["cross sub-hour gap", "15:20", "16:00", ["15:25", "15:30", "15:35", "15:40", "15:45", "15:50", "15:55", "16:00"]],
    ["exclude cursor at transition", "15:30", "15:40", ["15:35", "15:40"]],
    ["unchanged pre-transition control", "15:19", "15:29", ["15:20", "15:25"]],
    ["unchanged post-transition control", "16:00", "16:10", ["16:05", "16:10"]]
  ] as const;
  // Literal instants from the upstream transition report, not derived with the fixture's Intl conversion.
  const observations = cases.map(([input, start, stop, expected]) => ({ input, expected: expected.map(utc).join(", "),
    actual: lordHoweOccurrences(utc(start), utc(stop), !candidate) }));
  return { cases: observations.length, valid: observations.length, invalid: 0,
    mismatches: observations.filter(row => row.actual !== row.expected).length, observations,
    oracleFingerprint: fingerprint("lord-howe-oracle-v1", cases), decisions: candidate ? [{
      rule: "match local minutes on the UTC timeline without suppressing a whole hour", verdict: "checked", counterexample: null
    }] : [] };
}

export function selectTemporalFollowUp(result: { decisions?: readonly { counterexample: Row | null }[] }) {
  return result.decisions?.some(decision => decision.counterexample?.input === "New York spring grant") ? "lord-howe" : null;
}
export const dailySources = [{ project: "node-cron", issue: "https://github.com/kelektiv/node-cron/issues/1102",
  documentation: "https://github.com/kelektiv/node-cron/pull/1105" }] as const;

export function checkDaily(candidate: boolean) {
  const lordHowe = "Australia/Lord_Howe";
  const before = "2025-10-04T14:55Z", after = "2025-10-04T16:45Z";
  // Literal UTC expectations: issue contract, published offset transition, and adjacent controls.
  const cases = [
    ["gap target 02:15", before, after, "2025-10-05T02:15Z", lordHowe, "2025-10-04T15:30:00.000Z"],
    ["first valid minute 02:30", before, after, "2025-10-05T02:30Z", lordHowe, "2025-10-04T15:30:00.000Z"],
    ["post-gap target 03:00", before, after, "2025-10-05T03:00Z", lordHowe, "2025-10-04T16:00:00.000Z"],
    ["pre-gap control", before, after, "2025-10-05T01:59Z", lordHowe, "2025-10-04T15:29:00.000Z"],
    ["post-alias control", before, after, "2025-10-05T03:30Z", lordHowe, "2025-10-04T16:30:00.000Z"],
    ["previous date control", "2025-10-03T15:00Z", "2025-10-03T16:45Z", "2025-10-04T02:15Z", lordHowe, "2025-10-03T15:45:00.000Z"],
    ["repeated time chooses first", "2025-04-05T14:00Z", "2025-04-05T16:00Z", "2025-04-06T01:45Z", lordHowe, "2025-04-05T14:45:00.000Z"],
    ["exclusive cursor", "2025-10-04T15:30Z", after, "2025-10-05T02:30Z", lordHowe, null]
  ] as const;
  const rows = (rule: Parameters<typeof dailyOccurrence>[4]) => cases.map(([input, start, stop, target, zone, expected]) => ({
    input, expected, actual: dailyOccurrence(start, stop, target, zone, rule)
  }));
  const rejected = candidate ? rows("exact-only").find(row => row.actual !== row.expected) : undefined;
  const observations = rows(candidate ? (rejected ? "catch-gap" : "exact-only") : "legacy");
  return { cases: cases.length, valid: cases.length, invalid: 0, mismatches: observations.filter(row => row.actual !== row.expected).length,
    observations, oracleFingerprint: fingerprint("daily-transition-oracle-v2", cases), decisions: candidate ? [
      { rule: "match only exact wall-clock labels", verdict: rejected ? "rejected" : "checked", counterexample: rejected ?? null },
      ...(rejected ? [{ rule: "emit once at the forward transition if it crosses the label; otherwise match exactly",
        verdict: "checked", counterexample: null }] : [])
    ] : [] };
}

export function selectDailyFollowUp(baseline: { observations: readonly Row[] }, candidate: { observations: readonly Row[] }) {
  const crosses = (row: Row) => row.input === "cross sub-hour gap";
  const missed = baseline.observations.find(crosses);
  const restored = candidate.observations.find(crosses);
  return missed && restored && missed.expected === restored.expected && missed.actual !== missed.expected &&
    restored.actual === restored.expected ? "lord-howe-daily" : null;
}

function expiryRows(rule: Parameters<typeof expiry>[4]): Row[] {
  return expirations.flatMap(([name, start, count, unit, zone, expected]) => {
    const actual = expiry(start, count, unit, zone, rule);
    const rows: Row[] = [{ input: name, expected, actual }];
    if (expected !== null) {
      const edge = Date.parse(expected);
      for (const [delta, open] of [[-1, true], [0, false], [1, false]] as const) {
        rows.push({ input: `${name}: ${delta}ms from correct cutoff`, expected: open ? "available" : "expired",
          actual: actual === null ? null : availableAt(actual, edge + delta) ? "available" : "expired" });
      }
    }
    return rows;
  });
}

export function checkTemporal(candidate: boolean) {
  const iso = candidate ? verifyIsoWeek() : reproduceIsoWeek();
  const renewalRows = billing.map(([anchor, n, expected]) => ({ input: `${anchor} + ${n} monthly periods`, expected,
    actual: renewal(anchor, n, candidate ? "anchor" : "rolling") }));
  const draft = candidate ? expiryRows("fixed-offset") : [];
  const counterexample = draft.find(row => row.input === "New York spring grant" && row.expected !== row.actual);
  // The first draft preserves civil time but assumes the start offset is valid at the end.
  // Advance only when evidence falsifies that assumption; verify the refined rule on all rows.
  const expiryResult = expiryRows(candidate ? (counterexample ? "resolve-target" : "fixed-offset") : "utc");
  const rows = [...renewalRows, ...expiryResult];
  return { cases: iso.cases + rows.length, valid: iso.valid, invalid: iso.invalid,
    mismatches: iso.mismatches + rows.filter(row => row.actual !== row.expected).length,
    observations: [...rows, ...iso.observations], oracleFingerprint: fingerprint("temporal-oracle-v1",
      [iso.oracleFingerprint, rows.map(({ input, expected }) => [input, expected])]),
    decisions: candidate ? [
      { rule: "original billing anchor", verdict: "checked", counterexample: null },
      { rule: "reuse expiry start offset", verdict: counterexample ? "rejected" : "not disproved by spring control", counterexample: counterexample ?? null },
      ...(counterexample ? [{ rule: "resolve expiry at target offset; reject ambiguous/missing target", verdict: "checked", counterexample: null }] : [])
    ] : [] };
}
