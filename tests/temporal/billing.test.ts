import assert from "node:assert/strict";
import { test } from "node:test";
import { monthlyRenewalAt } from "../../src/playground/billing.js";

test("billing: preserves the UTC day and time when the target month contains it", () => {
  const startedAt = new Date("2025-01-15T12:30:00.000Z");
  const renewal = monthlyRenewalAt({ startedAt });
  assert.equal(renewal.toISOString(), "2025-02-15T12:30:00.000Z");
  assert.equal(startedAt.toISOString(), "2025-01-15T12:30:00.000Z");
});

test("billing: January 31 renews on February 28 in a common year", () => {
  const renewal = monthlyRenewalAt({ startedAt: new Date("2025-01-31T12:30:00.000Z") });
  assert.equal(renewal.toISOString(), "2025-02-28T12:30:00.000Z");
});

test("billing: January 31 renews on February 29 in a leap year", () => {
  const renewal = monthlyRenewalAt({ startedAt: new Date("2024-01-31T12:30:00.000Z") });
  assert.equal(renewal.toISOString(), "2024-02-29T12:30:00.000Z");
});

test("billing: a later renewal uses the original day when it exists again", () => {
  const renewal = monthlyRenewalAt({ startedAt: new Date("2025-01-31T12:30:00.000Z") }, 2);
  assert.equal(renewal.toISOString(), "2025-03-31T12:30:00.000Z");
});
