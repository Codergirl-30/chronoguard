import type { DailyJob } from "./types.js";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Demo only. The next run should keep the previous run's local time in the job's zone. */
export function nextDailyRunAt(job: DailyJob): Date {
  // Seeded bug: a fixed elapsed day ignores job.timeZone and shifts the local time across DST.
  return new Date(job.lastRunAt.getTime() + DAY_MS);
}
