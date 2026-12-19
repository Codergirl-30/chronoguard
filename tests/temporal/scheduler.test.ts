import assert from "node:assert/strict";
import { test } from "node:test";
import { nextDailyRunAt } from "../../src/playground/scheduler.js";

const timeZone = "America/New_York";

test("scheduler: keeps 09:00 local time on consecutive standard-time days", () => {
  // Both days are UTC−05:00.
  const next = nextDailyRunAt({ lastRunAt: new Date("2025-02-10T14:00:00.000Z"), timeZone });
  assert.equal(next.toISOString(), "2025-02-11T14:00:00.000Z");
});

test("scheduler: keeps 09:00 local time on spring-forward day", () => {
  // 09:00 EST the day before, 09:00 EDT the next day (23 elapsed hours).
  const next = nextDailyRunAt({ lastRunAt: new Date("2025-03-08T14:00:00.000Z"), timeZone });
  assert.equal(next.toISOString(), "2025-03-09T13:00:00.000Z");
});

test("scheduler: keeps 09:00 local time on fall-back day", () => {
  // 09:00 EDT the day before, 09:00 EST the next day (25 elapsed hours).
  const next = nextDailyRunAt({ lastRunAt: new Date("2025-11-01T13:00:00.000Z"), timeZone });
  assert.equal(next.toISOString(), "2025-11-02T14:00:00.000Z");
});
