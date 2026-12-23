import { checkedGapShift, compactClock, distantBrusselsHour, missedWeekdaySlot, nanosecondDowncast, transitionCacheOffset, wireTimestamp } from "../playground/temporal-final-fixtures.js";
import type { BacklogCase } from "./temporal-backlog-evidence.js";
type Vector = BacklogCase["vectors"][number];
const v = (input: string, expected: Vector["expected"], compute: Vector["compute"], reported?: string): Vector => ({ input, expected, compute, reported });
const source = (project: string, issue: string, retrievedAt: number, sha256: string) => [{ project, issue, documentation: issue, retrievedAt, sha256 }];
const gap = (wall: string, shift: bigint, offset: bigint, expected: string, reported?: string) =>
  v(`${wall} shift ${shift} ns, offset ${offset} ns`, expected, rule => checkedGapShift(wall, shift, offset, rule), reported);
const cached = (date: string, fallback: number, leading: number, expected: string, reported?: string) =>
  v(`${date}; fallback ${fallback}s; leading ${leading}s`, expected, rule => transitionCacheOffset(BigInt(Date.parse(date)) * 1_000_000n, fallback, leading, rule), reported);
const future = (date: string, expected: string, reported?: string) => v(date, expected, rule => distantBrusselsHour(date, rule), reported);
const downcast = (ns: bigint, expected: string, reported?: string) => v(`${ns} ns`, expected, rule => nanosecondDowncast(ns, rule), reported);
const wire = (ns: bigint, unit: bigint, expected: string, reported?: string) => v(`${ns} ns / ${unit}`, expected, rule => wireTimestamp(ns, unit, rule), reported);
const slots = (first: string, second: string, cutoff: string, expected: Vector["expected"], reported?: string) =>
  v(`${first}; ${second}; through ${cutoff}`, expected, rule => missedWeekdaySlot(first, second, cutoff, rule), reported);
const clock = (input: string, expected: string, reported?: string) => v(input, expected, rule => compactClock(input, rule), reported);
const max = (1n << 63n) - 1n;

export const temporalFinalCases: readonly BacklogCase[] = [
  { id: "future-timezone-cache-horizon", revision: 1, family: "timezone", name: "Brussels summer offsets disappear beyond the transition cache",
    sources: source("pandas", "https://github.com/pandas-dev/pandas/issues/65712", 1797958851672, "7eb26c9ab32b3edca0fc9268c2af8bc2c79b6c45631f05ab567c7d637357f0a2"),
    draft: "extend-cache", correction: "rule-fallback", vectors: [
      future("2100-07-01T00:00:00Z", "02", "01"), future("2200-07-01T00:00:00Z", "02", "01"),
      future("2200-01-01T00:00:00Z", "01"), future("2038-07-01T00:00:00Z", "02"), future("2300-07-01T00:00:00Z", "02")
    ] },
  { id: "gap-shift-int64-wrap", revision: 1, family: "timezone", name: "Nonexistent-time shift silently wraps a nanosecond timestamp",
    sources: source("pandas", "https://github.com/pandas-dev/pandas/issues/66697", 1797958851672, "ac5b1bf0eb207cc7bd1bc200c267c9454b172bd37e0d92bc23ae14f878df775e"),
    draft: "check-wall-only", correction: "check-both", vectors: [
      // The reported local 02:46:41.145224191 at -04:56:02 is 07:42:43.145224191 UTC.
      // Supply the synthetic correction offset separately to exercise both int64 operations.
      gap("2011-03-13T02:30:00Z", max, -18_000_000_000_000n, "OutOfBoundsDatetime", "1718-12-02T07:42:43.145224191"),
      gap("1970-01-01T00:00:00Z", max, -1n, "OutOfBoundsDatetime"),
      gap("1970-01-01T00:00:00Z", max, 0n, "2262-04-11T23:47:16.854775807"),
      gap("1970-01-01T00:00:00Z", -max, 1n, "OutOfBoundsDatetime"),
      gap("2011-03-13T02:30:00Z", 86_400_000_000_000n, -14_400_000_000_000n, "2011-03-14T06:30:00.000000000")
    ] },
  { id: "transition-sentinel-wrap", revision: 1, family: "timezone", name: "A historical transition sentinel destroys cache sort order",
    sources: source("pandas", "https://github.com/pandas-dev/pandas/pull/67826", 1797958852511, "b2e6cbdbe60d656ce95c14eb28e1b684dc960a9992658af13841694f7e21d2c0"),
    draft: "drop-leading-offset", correction: "carry-leading-offset", vectors: [
      cached("1884-01-01T00:00:00Z", -17_762, -17_762, "-18000", "-17762"),
      cached("1883-11-18T17:00:00Z", -17_762, -17_762, "-18000"),
      cached("1883-11-18T16:59:59Z", -18_000, -17_762, "-17762"),
      cached("2000-01-01T00:00:00Z", -17_762, -17_762, "-18000")
    ] },
  { id: "pre-epoch-nanosecond-floor", revision: 1, family: "calendar", name: "A pre-epoch downcast crosses into the Unix epoch",
    sources: source("Apache Iceberg Go", "https://github.com/apache/iceberg-go/pull/1586", 1797958851948, "47af879c042f99ace6ab163b8c67ff11fbd47f9982f832343c903c7dbafef331"),
    draft: "float-floor", correction: "integer-floor", vectors: [
      downcast(-1n, "-1", "0"), downcast(-1000n, "-1"), downcast(-1001n, "-2", "-1"),
      downcast(0n, "0"), downcast(999n, "0"), downcast(max, "9223372036854775"), downcast(-max, "-9223372036854776")
    ] },
  { id: "wire-timestamp-float-precision", revision: 1, family: "calendar", name: "Nanosecond serialization rounds a timestamp even at unchanged precision",
    sources: source("InfluxDB Python", "https://github.com/influxdata/influxdb-python/issues/649", 1797958851924, "46f748415409901e176b6f64de16405b4e2a1adb69ff4271311f9459ceb9a5c9"),
    draft: "fix-ns-only", correction: "integer-all-units", vectors: [
      wire(1_538_550_396_975_643_599n, 1n, "1538550396975643599", "1538550396975643648"),
      wire(1_728_083_455_123_456_789n, 1n, "1728083455123456789", "1728083455123456768"),
      wire(9_007_199_254_740_991_999n, 1000n, "9007199254740991"),
      wire(3_600_000_000_000n, 1n, "3600000000000"), wire(1_234_567n, 1000n, "1234")
    ] },
  { id: "irregular-weekday-catch-up", revision: 1, family: "scheduling", name: "Constant-spacing catch-up fabricates runs for an irregular schedule",
    sources: source("Kubernetes", "https://github.com/kubernetes/kubernetes/pull/119137", 1797958851943, "1a70367e770a8201bbdbcd43a49e4814190e03fe276706dde8ac4e8c42ee9630"),
    draft: "hours-without-weekdays", correction: "exact-weekday-slots", vectors: [
      slots("2023-07-07T06:30Z", "2023-07-07T10:30Z", "2023-07-09T12:00Z", "2023-07-07T14:30:00.000Z", "2023-07-09T10:30:00.000Z"),
      slots("2023-07-07T06:30Z", "2023-07-07T10:30Z", "2023-07-07T20:00Z", "2023-07-07T14:30:00.000Z", "2023-07-07T18:30:00.000Z"),
      slots("2023-07-07T06:30Z", "2023-07-07T10:30Z", "2023-07-10T06:30Z", "2023-07-10T06:30:00.000Z"),
      slots("2023-07-07T06:30Z", "2023-07-07T10:30Z", "2023-07-10T06:29Z", "2023-07-07T14:30:00.000Z"),
      slots("2023-07-07T06:30Z", "2023-07-07T10:30Z", "2023-07-07T06:29Z", null)
    ] },
  { id: "greedy-compact-hour-token", revision: 1, family: "parsing", name: "A greedy compact-time parser consumes a minute digit as an hour",
    sources: source("Go", "https://github.com/golang/go/issues/12919", 1797958871400, "acb37ec98e57219fdce437447cb01ffd981532fced54fbb72805ee46be1c6b14"),
    draft: "bound-hour-token", correction: "fixed-minute-width", vectors: [
      clock("618 AM", "06:18", "hour out of range"), clock("118 PM", "13:18", "parse error"), clock("1218 PM", "12:18"),
      clock("1200 AM", "00:00"), clock("659 AM", "06:59"), clock("660 AM", "parse error"), clock("1318 PM", "hour out of range")
    ] }
];
