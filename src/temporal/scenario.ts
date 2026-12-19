/** Inputs for the isolated synthetic playground, not production data or credentials. */
export type ScenarioInput =
  | { readonly category: "billing"; readonly timeZone: "UTC"; readonly input: { readonly startedAt: string; readonly monthsFromStart: number } }
  | { readonly category: "scheduler"; readonly timeZone: string; readonly input: { readonly lastRunAt: string } }
  | { readonly category: "auth"; readonly timeZone: "UTC"; readonly input: { readonly expiresAt: string } };

export type ScenarioDraft = ScenarioInput & { readonly simulatedAt: string };
export type Scenario = ScenarioDraft & { readonly id: string; readonly seed: number };
export type Category = Scenario["category"];
export type Outcome = string | boolean;

export const DAY_MS = 86_400_000;
export const MAX_SCENARIOS = 5_000;
export const MAX_RANGE_DAYS = 3_660;
export const DEFAULT_ZONES = ["America/New_York", "Europe/London", "Asia/Kolkata", "UTC"] as const;

export function parseInstant(value: string): number | undefined {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return undefined;
  const millis = Date.parse(value);
  return Number.isFinite(millis) && iso(millis) === value ? millis : undefined;
}

export function parseSweepDate(value: string, label: string): number {
  const millis = /^\d{4}-\d{2}-\d{2}$/.test(value) ? parseInstant(`${value}T00:00:00.000Z`) : undefined;
  if (millis === undefined || value.slice(0, 4) < "1970" || value.slice(0, 4) > "2099") {
    throw new RangeError(`${label} must be a valid YYYY-MM-DD date from 1970 through 2099.`);
  }
  return millis;
}

export function iso(millis: number): string {
  return new Date(millis).toISOString();
}
