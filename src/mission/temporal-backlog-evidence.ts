import { fingerprint } from "../orchestration/job.js";
import { intervalDuration, invoiceEnd, nextFoldLabel, offsetTimestamp } from "../playground/temporal-reliability.js";
import { calendarDayDifference, consistentIso, fixedOffsetSeconds, invoiceStartPair, minuteStarts, trialInvoice, wholeUnitSteps, zonedDisplay } from "../playground/temporal-boundaries.js";

import { temporalSourceCases } from "./temporal-source-cases.js";
import { temporalFinalCases } from "./temporal-final-cases.js";

export const backlogTarget = 30;
type Observation = string | null;
type Vector = { input: string; expected: Observation; reported?: string; compute: (rule: string) => Observation };
type Source = { project: string; issue: string; documentation: string; retrievedAt: number; sha256: string };
export type BacklogCase = {
  id: string; revision: number; family: "calendar" | "billing" | "scheduling" | "timezone" | "parsing";
  name: string; sources: readonly Source[]; vectors: readonly Vector[]; draft: string; correction: string;
};
const vector = (input: string, expected: Observation, compute: Vector["compute"], reported?: string): Vector => ({ input, expected, compute, reported });
const invoice = (month: string, proposed: number, anchor: number, expected: string, reported?: string) =>
  vector(`${month}: proposed ${proposed}, anchor ${anchor}`, expected, rule => invoiceEnd(month, proposed, anchor, rule), reported);
const offset = (input: string, expected: Observation, reported?: string) => vector(input, expected, rule => offsetTimestamp(input, rule), reported);
const interval = (start: string, stop: string, expected: string, reported?: string) =>
  vector(`${start} → ${stop}`, expected, rule => intervalDuration(start, stop, rule), reported);
const fold = (cursor: string, wall: string, expected: Observation, reported?: string, zone = "America/New_York") =>
  vector(`${zone}: ${wall} after ${cursor}`, expected, rule => nextFoldLabel(cursor, wall, zone, rule), reported);

const dateFnsAudit = [{ project: "date-fns", issue: "https://github.com/date-fns/date-fns/issues/4452", documentation: "https://github.com/date-fns/date-fns/issues/4452",
  retrievedAt: 1797958411936, sha256: "ec003165f5fede2ba340328cb8fa8492b0f52c37689104a3cc7f993b155b6e3e" }] as const;
const days = (start: string, stop: string, expected: string, reported?: string) =>
  vector(`${start} → ${stop}`, expected, rule => calendarDayDifference(start, stop, rule), reported);
const fixed = (input: string, expected: Observation, reported?: string) => vector(input, expected, rule => fixedOffsetSeconds(input, rule), reported);
const display = (value: number, zone: string, expected: string, reported?: string) =>
  vector(`${value} in ${zone}`, expected, rule => zonedDisplay(value, zone, rule), reported);
const minutes = (start: string, stop: string, expected: string, reported?: string) =>
  vector(`${start} → ${stop}`, expected, rule => minuteStarts(`2021-01-01T${start}Z`, `2021-01-01T${stop}Z`, rule), reported);
const step = (count: number, stride: number, expected: string, reported?: string) =>
  vector(`0..${count} by ${stride}`, expected, rule => wholeUnitSteps(count, stride, rule), reported);
const mixed = (input: string, expected: Observation, reported?: string) => vector(input, expected, rule => consistentIso(input, rule), reported);
const trial = (label: string, end: string, run: string, invoice: string, recurring: boolean, expected: string, reported?: string, zone = "UTC") =>
  vector(label, expected, rule => trialInvoice(end, run, zone, invoice, recurring, rule), reported);
const starts = (instant: string, zone: string, expected: string, reported?: string) =>
  vector(`${instant} in ${zone}`, expected, rule => invoiceStartPair(instant, zone, rule), reported);

// Manifest order sequences deduplicated, source-confirmed cases. Retain revisions for already written receipts.
export const backlogCases: readonly BacklogCase[] = [
  { id: "invoice-short-month-guard", revision: 1, family: "billing", name: "Short month leaves stale proposed invoice end",
    sources: [{ project: "Kill Bill", issue: "https://github.com/killbill/killbill/issues/127", documentation: "https://github.com/killbill/killbill/issues/127",
      retrievedAt: 1797951037424, sha256: "67cdad539064f8f3453ec365a15dcc5ff5086c9f197a03a9dbf77beddb7bcd2d" }],
    draft: "copy-anchor", correction: "clamp-anchor", vectors: [
      invoice("2017-04", 28, 31, "2017-04-30", "2017-04-28"),
      invoice("2017-03", 28, 31, "2017-03-31"), invoice("2017-02", 28, 31, "2017-02-28"),
      invoice("2024-02", 28, 31, "2024-02-29"), invoice("2024-06", 15, 15, "2024-06-15")
    ] },
  { id: "offset-component-overflow", revision: 1, family: "parsing", name: "Out-of-range UTC-offset components normalize silently",
    sources: [{ project: "date-fns", issue: "https://github.com/date-fns/date-fns/issues/4480", documentation: "https://github.com/date-fns/date-fns/issues/4478",
      retrievedAt: 1797951050761, sha256: "08c92ea3c651c919a69098f20e5486ebb553936183f71c3edd508d0f3a52e274" },
    { project: "CPython (same defect family)", issue: "https://github.com/python/cpython/issues/126883", documentation: "https://github.com/python/cpython/issues/126883",
      retrievedAt: 1797951050125, sha256: "f0b31398cc10b13a8ebb47cbd3de2ce0be4d5ee13fb7bba614a6fc74291c2426" }],
    draft: "hours-and-minutes", correction: "all-components", vectors: [
      offset("2020-01-01T00:00:00+99:00", null, "2019-12-27T21:00:00.000Z"),
      offset("2020-01-01T00:00:00+05:60", null, "2019-12-31T18:00:00.000Z"),
      offset("2020-01-01T00:00+00:90", null, "2019-12-31T22:30:00.000Z"),
      offset("2020-01-01T00:00:00+05:00:99", null, "2019-12-31T18:58:21.000Z"),
      offset("2020-01-01T00:00:00+23:59:59", "2019-12-31T00:00:01.000Z"),
      offset("2020-01-01T00:00-03:30", "2020-01-01T03:30:00.000Z"),
      offset("2020-01-01T00:00:00Z", "2020-01-01T00:00:00.000Z"),
      offset("2020-02-30T00:00:00+05:30", null), offset("2020-01-01T00:00+05:30\n", null)
    ] },
  { id: "unfinished-month-duration", revision: 1, family: "calendar", name: "Unfinished month produces negative duration components",
    sources: [{ project: "date-fns", issue: "https://github.com/date-fns/date-fns/pull/4294", documentation: "https://github.com/date-fns/date-fns/pull/4294",
      retrievedAt: 1797951062354, sha256: "f420353ff01dfe68d3f87a4e3a5e2a99c22912f74ffda94c1c9cfd314975abd5" }],
    draft: "date-only", correction: "compare-anniversary-instant", vectors: [
      interval("2026-01-28T22:45:00Z", "2026-02-28T16:23:00Z", "0m 30d 17h 38min", "1m 0d -6h -22min"),
      interval("2026-01-28T22:45:00Z", "2026-02-28T22:44:00Z", "0m 30d 23h 59min", "1m 0d 0h -1min"),
      interval("2026-01-28T22:45:00Z", "2026-02-28T22:45:00Z", "1m 0d 0h 0min"),
      interval("2026-01-31T22:45:00Z", "2026-02-28T22:45:00Z", "1m 0d 0h 0min"),
      interval("2024-01-31T22:45:00Z", "2024-02-29T22:45:00Z", "1m 0d 0h 0min"),
      interval("2026-01-10T00:00:00Z", "2026-01-11T02:15:00Z", "0m 1d 2h 15min")
    ] },
  { id: "fold-next-before-cursor", revision: 1, family: "scheduling", name: "Repeated hour next-date lookup returns an instant before its cursor",
    sources: [{ project: "node-cron", issue: "https://github.com/kelektiv/node-cron/issues/1087#issuecomment-5981786081", documentation: "https://github.com/kelektiv/node-cron/issues/1087#issuecomment-5981786081",
      retrievedAt: 1797951063893, sha256: "cec418b17ca0ed4197ced9fe1159d535f3d3fbb8061b6c6bf070bad9c1658114" }],
    draft: "discard-earliest", correction: "first-alias-strictly-after-cursor", vectors: [
      fold("2026-11-01T06:00Z", "2026-11-01T01:30Z", "2026-11-01T06:30:00.000Z", "2026-11-01T05:30:00.000Z"),
      fold("2026-11-01T06:29Z", "2026-11-01T01:30Z", "2026-11-01T06:30:00.000Z", "2026-11-01T05:30:00.000Z"),
      fold("2026-11-01T05:29Z", "2026-11-01T01:30Z", "2026-11-01T05:30:00.000Z"),
      fold("2026-11-01T05:30Z", "2026-11-01T01:30Z", "2026-11-01T06:30:00.000Z"),
      fold("2026-11-01T06:30Z", "2026-11-01T01:30Z", null),
      fold("2026-11-02T06:00Z", "2026-11-02T01:30Z", "2026-11-02T06:30:00.000Z")
    ] },
  { id: "year-zero-calendar-day", revision: 1, family: "calendar", name: "Year-zero leap day normalizes to March",
    sources: dateFnsAudit, draft: "shift-low-years", correction: "set-full-civil-date", vectors: [
      days("0000-02-28", "0000-02-29", "1", "2"), days("0000-02-29", "0000-03-01", "1"),
      days("0000-03-01", "0000-02-28", "-2"), days("0099-12-31", "0100-01-01", "1"),
      days("1900-02-28", "1900-03-01", "1"), days("2000-02-28", "2000-03-01", "2")
    ] },
  { id: "negative-subhour-offset-sign", revision: 1, family: "timezone", name: "Negative sub-hour offsets lose their sign",
    sources: dateFnsAudit, draft: "minute-sign", correction: "all-sign", vectors: [
      fixed("-00:30", "-1800", "1800"), fixed("-00:00:30", "-30"), fixed("-00:44:30", "-2670"),
      fixed("-02:30", "-9000"), fixed("+00:30", "1800"), fixed("-00:00", "0"), fixed("+00:60", null)
    ] },
  { id: "reversed-minute-boundary", revision: 1, family: "calendar", name: "Reversed interval yields off-minute timestamps",
    sources: dateFnsAudit, draft: "round-both", correction: "floor-both", vectors: [
      minutes("10:00:30", "09:57:10", "10:00:00,09:59:00,09:58:00,09:57:00", "09:59:10,09:58:10,09:57:10"),
      minutes("09:57:10", "10:00:30", "09:57:00,09:58:00,09:59:00,10:00:00"),
      minutes("10:00:00", "09:58:00", "10:00:00,09:59:00,09:58:00"),
      minutes("09:57:55", "09:57:50", "09:57:00"),
      minutes("10:00:00", "10:00:00", "10:00:00")
    ] },
  { id: "fractional-step-nonprogress", revision: 1, family: "scheduling", name: "A subunit interval step leaves the cursor unchanged",
    sources: dateFnsAudit, draft: "reject-positive-subunit", correction: "normalize-step", vectors: [
      step(4, 0.5, "[]", "non-advancing cursor"), step(4, -0.5, "[]", "non-advancing cursor"),
      step(4, 0, "[]"), step(4, 1, "[0,1,2,3,4]"), step(4, -2, "[4,2,0]"), step(4, 2, "[0,2,4]")
    ] },
  { id: "invalid-zoned-date-display", revision: 1, family: "timezone", name: "Stringifying an invalid zoned date throws",
    sources: dateFnsAudit, draft: "only-nan", correction: "check-date-validity", vectors: [
      display(NaN, "Europe/London", "Invalid Date", "RangeError: Invalid time value"),
      display(Infinity, "Europe/London", "Invalid Date"), display(8_640_000_000_000_001, "UTC", "Invalid Date"),
      display(0, "UTC", "00:00"), display(Date.parse("2021-07-01T00:00Z"), "Europe/London", "01:00")
    ] },
  { id: "mixed-iso-format-shape", revision: 1, family: "parsing", name: "Date parser accepts mixed basic and extended syntax",
    sources: [{ project: "CPython", issue: "https://github.com/python/cpython/issues/115783", documentation: "https://github.com/python/cpython/issues/115783",
      retrievedAt: 1797958412381, sha256: "bfee72c8d7007cda913f68da1adb5ba83aba07aa6fe216e28f03535ca32af8ca" }],
    draft: "match-date-and-time", correction: "one-format", vectors: [
      mixed("2024-01-17T15:21:00-0800", null, "2024-01-17T23:21:00.000Z"),
      mixed("20240117T15:21:00-08:00", null), mixed("2024-01-17T152100-08:00", null),
      mixed("20240117T152100-08:00", null), mixed("20240117T152100-0800", "2024-01-17T23:21:00.000Z"),
      mixed("2024-01-17T15:21:00-08:00", "2024-01-17T23:21:00.000Z"), mixed("20240117T152100Z", "2024-01-17T15:21:00.000Z"),
      mixed("2024-02-30T15:21:00Z", null)
    ] },
  { id: "trial-renewal-midnight-duplicate", revision: 1, family: "billing", name: "Renewal and delayed trial-end job bill the same period",
    sources: [{ project: "Lago", issue: "https://github.com/getlago/lago-api/pull/7049", documentation: "https://github.com/getlago/lago-api/pull/7049",
      retrievedAt: 1797958555006, sha256: "250a12b7fb497e011b94a3926fccffa67753cb3564f6f1b85f2a99d482d1c1e5" }],
    draft: "trial-day-only", correction: "inclusive-customer-date-range", vectors: [
      trial("prior day renewal; post-midnight run", "2026-11-04T23:40Z", "2026-11-05T00:35Z", "2026-11-04T00:20Z", true, "skip", "emit"),
      trial("run-day renewal", "2026-11-04T23:40Z", "2026-11-05T00:35Z", "2026-11-05T00:20Z", true, "skip"),
      trial("renewal before trial ends", "2026-11-04T23:40Z", "2026-11-05T00:35Z", "2026-11-03T00:20Z", true, "emit"),
      trial("same day but not recurring", "2026-11-04T23:40Z", "2026-11-05T00:35Z", "2026-11-04T00:20Z", false, "emit"),
      trial("customer date disagrees with UTC", "2026-11-05T07:40Z", "2026-11-05T08:35Z", "2026-11-04T09:00Z", true, "skip", "emit", "America/Los_Angeles"),
      trial("same-day control", "2026-11-05T10:10Z", "2026-11-05T10:35Z", "2026-11-05T00:20Z", true, "skip")
    ] },
  { id: "usage-item-invoice-start-zone", revision: 1, family: "billing", name: "Usage and recurring items project different invoice dates",
    sources: [{ project: "Kill Bill", issue: "https://github.com/killbill/killbill/issues/1966", documentation: "https://github.com/killbill/killbill/issues/1966",
      retrievedAt: 1797958554493, sha256: "785cb9926bac6406b86acfa9f3fc2e3f6c8a7c080d5a2a25874d6492acdb5fff" }],
    draft: "winter-offset", correction: "project-both-in-account-zone", vectors: [
      starts("2024-02-01T06:30Z", "America/Los_Angeles", "2024-01-31/2024-01-31", "2024-01-31/2024-02-01"),
      starts("2024-07-01T07:30Z", "America/Los_Angeles", "2024-07-01/2024-07-01"),
      starts("2024-07-01T06:59Z", "America/Los_Angeles", "2024-06-30/2024-06-30"),
      starts("2024-02-01T06:30Z", "UTC", "2024-02-01/2024-02-01"),
      starts("2024-01-31T19:30Z", "Asia/Kolkata", "2024-02-01/2024-02-01")
    ] },
  ...temporalSourceCases,
  ...temporalFinalCases
];

export function checkBacklogCase(entry: BacklogCase, candidate: boolean) {
  const { vectors } = entry;
  const evaluate = (rule: string) => vectors.map(({ input, expected, compute }) => ({ input, expected, actual: compute(rule) }));
  const mismatched = ({ expected, actual }: { expected: Observation; actual: Observation }) => expected !== actual;
  const draft = candidate ? evaluate(entry.draft).find(mismatched) : undefined;
  const observations = evaluate(candidate ? (draft ? entry.correction : entry.draft) : "legacy");
  if (!candidate && (!vectors.some(row => row.reported !== undefined && row.reported !== row.expected) ||
      vectors.some((row, index) => row.reported !== undefined && row.reported !== observations[index].actual))) {
    throw new Error(`Fixture did not reproduce the documented baseline for ${entry.id}.`);
  }
  return { cases: vectors.length, valid: vectors.length, invalid: 0, mismatches: observations.filter(mismatched).length, observations,
    oracleFingerprint: fingerprint(`${entry.id}-oracle-${entry.revision}`, vectors.map(row => [row.input, row.expected, row.reported ?? null])),
    decisions: candidate ? [{ rule: entry.draft, verdict: draft ? "rejected" : "checked", counterexample: draft ?? null },
      ...(draft ? [{ rule: entry.correction, verdict: observations.some(mismatched) ? "rejected" : "checked", counterexample: observations.find(mismatched) ?? null }] : [])] : [] };
}
