import { DAY_MS, iso, parseInstant, type Outcome, type Scenario } from "./scenario.js";

export type OracleResult =
  | { readonly status: "supported"; readonly expected: Outcome }
  | { readonly status: "unsupported"; readonly reason: string };

const formatters = new Map<string, Intl.DateTimeFormat>();
function zoneFormatter(timeZone: string): Intl.DateTimeFormat {
  if (!/^[A-Za-z][A-Za-z0-9_+/-]{0,127}$/.test(timeZone)) throw new RangeError("Invalid IANA zone.");
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-GB", {
      timeZone, calendar: "gregory", numberingSystem: "latn", hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit"
    });
    if (formatters.size >= 32) formatters.clear();
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

export function isSupportedZone(timeZone: string): boolean {
  try {
    zoneFormatter(timeZone);
    return true;
  } catch (error) {
    if (error instanceof RangeError) return false;
    throw error;
  }
}

/** Encode the local wall-clock fields on a UTC calendar axis, not as a zoned instant. */
function wallTimeAt(millis: number, timeZone: string): number {
  const fields: Record<string, number> = {};
  for (const { type, value } of zoneFormatter(timeZone).formatToParts(millis)) {
    if (type !== "literal") fields[type] = Number(value);
  }
  // setUTCFullYear avoids Date.UTC's remapping of years 0–99.
  const wall = new Date(0);
  wall.setUTCFullYear(fields.year, fields.month - 1, fields.day);
  wall.setUTCHours(fields.hour, fields.minute, fields.second, new Date(millis).getUTCMilliseconds());
  return wall.getTime();
}

export function offsetAt(millis: number, timeZone: string): number {
  return wallTimeAt(millis, timeZone) - millis;
}

/** Find matching instants from nearby offsets, verifying each by round-tripping the wall time. */
export function resolveWallTime(wall: number, timeZone: string): number[] {
  const matches = new Set<number>();
  const halfDay = DAY_MS / 2;
  for (let step = -3; step <= 3; step++) {
    const instant = wall - offsetAt(wall + step * halfDay, timeZone);
    if (wallTimeAt(instant, timeZone) === wall) matches.add(instant);
  }
  return [...matches].sort((a, b) => a - b);
}

const supported = (expected: Outcome): OracleResult => ({ status: "supported", expected });
const unsupported = (reason: string): OracleResult => ({ status: "unsupported", reason });

export function evaluateOracle(scenario: Scenario): OracleResult {
  const simulated = parseInstant(scenario.simulatedAt);
  if (simulated === undefined) return unsupported("invalid-simulated-timestamp");
  switch (scenario.category) {
    case "billing": {
      const start = parseInstant(scenario.input.startedAt);
      const months = scenario.input.monthsFromStart;
      if (start === undefined || scenario.simulatedAt !== scenario.input.startedAt ||
          !Number.isInteger(months) || months < 1 || months > 120 || scenario.timeZone !== "UTC") {
        return unsupported("invalid-billing-input");
      }
      const anchor = new Date(start);
      const monthIndex = anchor.getUTCFullYear() * 12 + anchor.getUTCMonth() + months;
      const year = Math.floor(monthIndex / 12);
      const month = monthIndex % 12 + 1;
      if (year < 1970 || year > 9999) return unsupported("billing-year-out-of-range");
      const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
      const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
      const day = Math.min(anchor.getUTCDate(), days[month - 1]);
      const two = (value: number) => String(value).padStart(2, "0");
      return supported(`${year}-${two(month)}-${two(day)}${scenario.input.startedAt.slice(10)}`);
    }
    case "scheduler": {
      if (scenario.simulatedAt !== scenario.input.lastRunAt || simulated < 0 ||
          new Date(simulated).getUTCFullYear() > 2100) return unsupported("invalid-scheduler-input");
      if (!isSupportedZone(scenario.timeZone)) return unsupported("unsupported-timezone");
      // Advance the local Gregorian date, not the previous run's elapsed time.
      const nextWall = new Date(wallTimeAt(simulated, scenario.timeZone));
      nextWall.setUTCDate(nextWall.getUTCDate() + 1);
      const candidates = resolveWallTime(nextWall.getTime(), scenario.timeZone);
      if (candidates.length === 0) return unsupported("nonexistent-local-time");
      if (candidates.length > 1) return unsupported("ambiguous-local-time");
      return supported(iso(candidates[0]));
    }
    case "auth": {
      const expiry = parseInstant(scenario.input.expiresAt);
      if (expiry === undefined || scenario.timeZone !== "UTC") return unsupported("invalid-auth-input");
      // At zero remaining lifetime the session is no longer active.
      return supported(expiry - simulated > 0);
    }
  }
}
