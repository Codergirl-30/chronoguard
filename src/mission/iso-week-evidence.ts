import { fingerprint } from "../orchestration/job.js";
import { decodeLegacyWeekDate, decodeStrictWeekDate } from "../playground/iso-week.js";

export const citations = [
  { project: "pandas", issue: "https://github.com/pandas-dev/pandas/issues/60885", documentation: "https://pandas.pydata.org/pandas-docs/stable/reference/api/pandas.Series.dt.isocalendar.html" },
  { project: "CPython", issue: "https://github.com/python/cpython/issues/90750", documentation: "https://docs.python.org/3/library/datetime.html#datetime.date.fromisocalendar" },
  { project: "DuckDB", issue: "https://github.com/duckdb/duckdb/issues/5776", documentation: "https://duckdb.org/docs/2.0/sql/functions/datepart" }
] as const;

type Row = { input: string; expected: string | null; actual: string | null };
const examples = ["2024-W53-1", "2021-W53-1", "2020-W53-7", "2025-W01-2", "2024-W52-7"];
const dayMs = 86_400_000;

/** Independent direction: label Gregorian dates by the Thursday of their week. */
function oracle() {
  const dates = new Map<string, string>();
  for (let ms = Date.UTC(1999, 11, 28); ms < Date.UTC(2400, 0, 8); ms += dayMs) {
    const date = new Date(ms);
    const weekday = date.getUTCDay() || 7;
    const thursday = new Date(ms + (4 - weekday) * dayMs);
    const year = thursday.getUTCFullYear();
    if (year < 2000 || year >= 2400) continue;
    const week = Math.floor((thursday.getTime() - Date.UTC(year, 0, 1)) / (7 * dayMs)) + 1;
    dates.set(`${year}-W${String(week).padStart(2, "0")}-${weekday}`, date.toISOString().slice(0, 10));
  }
  return dates;
}

function check(parse: (input: string) => string, retainExamples: boolean) {
  const dates = oracle();
  const cases: [string, string | null][] = [];
  const observations: Row[] = [];
  let mismatches = 0;
  for (let year = 2000; year < 2400; year++) {
    for (let week = 1; week <= 53; week++) {
      for (let day = 1; day <= 7; day++) {
        const input = `${year}-W${String(week).padStart(2, "0")}-${day}`;
        const expected = dates.get(input) ?? null;
        let actual: string | null = null;
        try { actual = parse(input); }
        catch (error) { if (!(error instanceof RangeError)) throw error; }
        if (actual !== expected) mismatches++;
        if (retainExamples && examples.includes(input)) observations.push({ input, expected, actual });
        cases.push([input, expected]);
      }
    }
  }
  return { cases: cases.length, valid: dates.size, invalid: cases.length - dates.size, mismatches, observations,
    oracleFingerprint: fingerprint("iso-week-oracle-v1", cases) };
}

export const reproduceIsoWeek = () => check(decodeLegacyWeekDate, true);
export const verifyIsoWeek = () => check(decodeStrictWeekDate, true);
