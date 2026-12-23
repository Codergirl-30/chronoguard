import { fractionalTime, koreanMeridiem, monthStarts, ordinalTimestamp, previousAnniversary } from "../playground/temporal-source-fixtures.js";
import type { BacklogCase } from "./temporal-backlog-evidence.js";

type V = BacklogCase["vectors"][number];
const row = (input: string, expected: V["expected"], compute: V["compute"], reported?: string): V => ({ input, expected, compute, reported });
const source = (project: string, issue: string, retrievedAt: number, sha256: string) => [{ project, issue, documentation: issue, retrievedAt, sha256 }];
const months = (start: string, count: number, zone: string, expected: string, reported?: string) =>
  row(`${start} in ${zone}, ${count} months`, expected, rule => monthStarts(start, count, zone, rule), reported);
const fraction = (input: string, expected: V["expected"], reported?: string) => row(input, expected, rule => fractionalTime(input, rule), reported);
const ordinal = (input: string, expected: V["expected"], reported?: string, fallback = "+08:00") => row(input, expected, rule => ordinalTimestamp(input, fallback, rule), reported);
const period = (token: string, clock: string, expected: V["expected"], reported?: string) => row(`${token} ${clock}`, expected, rule => koreanMeridiem(token, clock, rule), reported);
const prior = (before: string, month: number, date: number, expected: V["expected"], reported?: string) =>
  row(`${month}/${date} before ${before}`, expected, rule => previousAnniversary(`${before}T00:00:00`, month, date, rule), reported);

export const temporalSourceCases: readonly BacklogCase[] = [
  { id: "midnight-gap-month-start", revision: 1, family: "timezone", name: "A midnight gap shifts every enumerated month start",
    sources: source("date-fns", "https://github.com/date-fns/date-fns/issues/4452", 1797958411936, "ec003165f5fede2ba340328cb8fa8492b0f52c37689104a3cc7f993b155b6e3e"),
    draft: "carry-initial-offset", correction: "normalize-each-month-start", vectors: [
      months("2021-09-05T12:00:00", 3, "America/Santiago", "2021-09-01T04:00:00.000Z,2021-10-01T03:00:00.000Z,2021-11-01T03:00:00.000Z", "2021-09-01T05:00:00.000Z,2021-10-01T04:00:00.000Z,2021-11-01T04:00:00.000Z"),
      months("2021-09-04T12:00:00", 2, "America/Santiago", "2021-09-01T04:00:00.000Z,2021-10-01T03:00:00.000Z"),
      months("2021-09-05T12:00:00", 2, "UTC", "2021-09-01T00:00:00.000Z,2021-10-01T00:00:00.000Z"),
      months("2021-12-31T12:00:00", 2, "UTC", "2021-12-01T00:00:00.000Z,2022-01-01T00:00:00.000Z")
    ] },
  { id: "iso-fractional-second-scale", revision: 1, family: "parsing", name: "Zone-free decimal seconds read as integer milliseconds",
    sources: source("Day.js", "https://github.com/iamkun/dayjs/issues/1923", 1797958715026, "7e4142981f40c3571ecd49d001a23168ce6602bb5207c041113f0ad764ace5e4"),
    draft: "one-digit-only", correction: "right-pad", vectors: [
      fraction("2000-01-01T00:00:00.5", "2000-01-01T00:00:00.500Z", "2000-01-01T00:00:00.005Z"),
      fraction("2000-01-01T00:00:00.06", "2000-01-01T00:00:00.060Z"), fraction("2000-01-01T00:00:00.006", "2000-01-01T00:00:00.006Z"),
      fraction("2000-01-01T00:00:00.5679", "2000-01-01T00:00:00.567Z"), fraction("2000-01-01T00:00:00.5Z", "2000-01-01T00:00:00.500Z"),
      fraction("2000-01-01T00:00:00", "2000-01-01T00:00:00.000Z"), fraction("2000-02-30T00:00:00.5", null)
    ] },
  { id: "ordinal-date-drops-offset", revision: 1, family: "parsing", name: "Ordinal date parsing discards a valid UTC offset",
    sources: source("Luxon", "https://github.com/moment/luxon/issues/892", 1797958714834, "ede71bc74ab7fa762ea728b54fd0e80f5b7febc9f839825000acf2d92ba32524"),
    draft: "colon-only", correction: "explicit-first", vectors: [
      ordinal("2013-039T09:30:26.123+09:00", "2013-02-08T00:30:26.123Z", "2013-02-08T01:30:26.123Z"),
      ordinal("2013-039T07:00:00.00+0600", "2013-02-08T01:00:00.000Z", "2013-02-07T23:00:00.000Z"),
      ordinal("2024-060T00:00:00Z", "2024-02-29T00:00:00.000Z"), ordinal("2024-001T00:30:00-03:30", "2024-01-01T04:00:00.000Z"),
      ordinal("2013-039T07:00:00", "2013-02-07T23:00:00.000Z"), ordinal("2023-366T00:00:00Z", null), ordinal("2024-000T00:00:00Z", null)
    ] },
  { id: "localized-meridiem-lost", revision: 1, family: "parsing", name: "Korean meridiem is ignored while parsing a wall time",
    sources: source("Day.js", "https://github.com/iamkun/dayjs/issues/1373", 1797958715638, "00d1089537ca198c015a65e3d77266187d4c93c40082eedf687d00655355c8ae"),
    draft: "add-twelve", correction: "resolve-twelve-hour-clock", vectors: [
      period("오후", "3:30:00", "15:30:00", "03:30:00"), period("오전", "3:30:00", "03:30:00"),
      period("오후", "12:00:00", "12:00:00"), period("오전", "12:00:00", "00:00:00"),
      period("오후", "11:59:59", "23:59:59"), period("밤", "3:30:00", null), period("오전", "0:30:00", null)
    ] },
  { id: "leap-day-previous-run", revision: 1, family: "scheduling", name: "Backward scheduling fails in common years",
    sources: source("OpenClaw", "https://github.com/openclaw/openclaw/pull/195908", 1797958715803, "e0721ae8f30348d0ea8ce6dc7f24eb8ef539283b5b96f537be7f0893dec35b5f"),
    draft: "suppress-error", correction: "skip-invalid-years", vectors: [
      prior("2026-12-15", 2, 29, "2024-02-29T00:00:00.000Z", "TypeError"), prior("2024-02-29", 2, 29, "2020-02-29T00:00:00.000Z"),
      prior("2024-03-01", 2, 29, "2024-02-29T00:00:00.000Z"), prior("2104-02-29", 2, 29, "2096-02-29T00:00:00.000Z"),
      prior("2026-12-15", 2, 31, null, "TypeError"), prior("2026-12-15", 11, 2, "2026-11-02T00:00:00.000Z")
    ] }
];
