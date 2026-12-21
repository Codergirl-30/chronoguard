import { identifyScenario } from "./evidence.js";
import { compareCodeUnits } from "./order.js";
import { isSupportedZone, offsetAt, resolveWallTime } from "./oracle.js";
import { DAY_MS, DEFAULT_ZONES, MAX_RANGE_DAYS, MAX_SCENARIOS, iso, parseSweepDate, type Scenario, type ScenarioDraft } from "./scenario.js";

export interface SweepOptions {
  readonly seed: number;
  /** Inclusive anchor dates: UTC for billing/auth; local calendar dates for scheduler. */
  readonly from: string;
  readonly to: string;
  readonly referenceDate: string;
  readonly timeZones?: readonly string[];
  readonly limit?: number;
}

function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
}

export function generateScenarios(options: SweepOptions): Scenario[] {
  const { seed } = options;
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffff_ffff) throw new RangeError("seed must be a uint32.");
  const from = parseSweepDate(options.from, "from");
  const to = parseSweepDate(options.to, "to");
  const reference = parseSweepDate(options.referenceDate, "referenceDate");
  if (to < from || (to - from) / DAY_MS + 1 > MAX_RANGE_DAYS) {
    throw new RangeError(`The inclusive range must span 1–${MAX_RANGE_DAYS} days.`);
  }
  if (reference < from || reference > to) throw new RangeError("referenceDate must lie inside the range.");
  const limit = options.limit ?? 1_000;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_SCENARIOS) {
    throw new RangeError(`limit must be an integer from 1 to ${MAX_SCENARIOS}.`);
  }
  const requestedZones = options.timeZones ?? DEFAULT_ZONES;
  if (!Array.isArray(requestedZones) || requestedZones.length < 1 || requestedZones.length > 8 ||
      requestedZones.some(zone => typeof zone !== "string" || !isSupportedZone(zone))) {
    throw new RangeError("timeZones must contain 1–8 IANA zones supported by this Node installation.");
  }
  const zones = [...new Set<string>(requestedZones)].sort(compareCodeUnits);
  const random = seededRandom(seed);
  const choose = (count: number) => Math.floor(random() * count);
  const buckets = new Map<string, Map<string, ScenarioDraft>>();
  const add = (purpose: string, draft: ScenarioDraft) => {
    const key = `${draft.category}/${purpose}/${draft.timeZone}`;
    const bucket = buckets.get(key) ?? new Map<string, ScenarioDraft>();
    // Draft keys have fixed insertion order here; evidence IDs use canonical serialization.
    bucket.set(JSON.stringify(draft), draft);
    buckets.set(key, bucket);
  };
  for (let day = from; day <= to; day += DAY_MS) {
    const calendar = new Date(day);
    const date = calendar.getUTCDate();
    const monthEnd = new Date(day + 3 * DAY_MS).getUTCMonth() !== calendar.getUTCMonth();
    const control = day === from || day === reference || date === 15;
    if (control || monthEnd) {
      const at = iso(day + (8 * 60 + choose(600)) * 60_000 + choose(1_000));
      for (const monthsFromStart of monthEnd ? [1, 2 + choose(11)] : [1]) {
        add(monthEnd ? "month-end" : "control", {
          category: "billing", timeZone: "UTC", simulatedAt: at, input: { startedAt: at, monthsFromStart }
        });
      }
      const expiry = day + (8 * 60 + choose(600)) * 60_000;
      for (const delta of [-1, 0, 1]) {
        add(`expiry${delta}`, {
          category: "auth", timeZone: "UTC", simulatedAt: iso(expiry + delta), input: { expiresAt: iso(expiry) }
        });
      }
    }
  }

  for (const timeZone of zones) {
    const transitions = new Set<number>();
    const noon = DAY_MS / 2;
    let prior = offsetAt(from - DAY_MS + noon, timeZone);
    for (let day = from; day <= to + 2 * DAY_MS; day += DAY_MS) {
      const offset = offsetAt(day + noon, timeZone);
      if (offset !== prior) {
        for (const delta of [-2, -1, 0, 1]) transitions.add(day + delta * DAY_MS);
      }
      prior = offset;
    }
    for (let day = from; day <= to; day += DAY_MS) {
      const transition = transitions.has(day);
      const control = day === from || day === reference || new Date(day).getUTCDate() === 15;
      if (!transition && !control) continue;
      // Include early hours near transitions to exercise undefined gap/fold policy too.
      const hours = transition ? [9, 0, 1, 2, 3] : [8 + choose(9)];
      for (const hour of hours) {
        const wall = day + (hour * 60 + choose(60)) * 60_000;
        for (const instant of resolveWallTime(wall, timeZone)) {
          const lastRunAt = iso(instant);
          add(transition ? "offset-transition" : "control", {
            category: "scheduler", timeZone, simulatedAt: lastRunAt, input: { lastRunAt }
          });
        }
      }
    }
  }

  // Seeded shuffle within each stratum, then take one from each in turn so a
  // bounded sample is not consumed by the first dates or a single category.
  const ordered = [...buckets.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  const queues = ordered.map(([, bucket]) => {
    const entries = [...bucket.values()];
    for (let i = entries.length - 1; i > 0; i--) {
      const j = choose(i + 1);
      [entries[i], entries[j]] = [entries[j], entries[i]];
    }
    return entries;
  });
  const result: Scenario[] = [];
  for (let row = 0; result.length < limit && queues.some(queue => row < queue.length); row++) {
    for (const queue of queues) {
      if (row < queue.length) result.push(identifyScenario(seed, queue[row]));
      if (result.length === limit) break;
    }
  }
  return result;
}
