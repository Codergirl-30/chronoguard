import assert from "node:assert/strict";
import { test } from "node:test";
import { isSessionActive } from "../../src/playground/auth.js";
import { ManualClock } from "../../src/temporal/clock.js";

const expiry = "2025-06-01T12:00:00.000Z";

test("auth: session is active one millisecond before expiry", () => {
  const session = { expiresAt: new Date(expiry) };
  const clock = new ManualClock(new Date("2025-06-01T11:59:59.999Z"));
  assert.equal(isSessionActive(session, clock), true);
});

test("auth: session is expired at the exact expiry instant", () => {
  const session = { expiresAt: new Date(expiry) };
  const clock = new ManualClock(new Date("2025-06-01T11:59:59.999Z"));
  clock.advanceBy(1);
  assert.equal(isSessionActive(session, clock), false);
});

test("auth: session is expired one millisecond after expiry", () => {
  const session = { expiresAt: new Date(expiry) };
  const clock = new ManualClock(new Date(expiry));
  clock.advanceBy(1);
  assert.equal(isSessionActive(session, clock), false);
});

test("clock: each instance and each returned Date are independent", () => {
  const instant = new Date(expiry);
  const first = new ManualClock(instant);
  const second = new ManualClock(instant);
  instant.setTime(0);
  first.now().setTime(0);
  assert.equal(first.now().toISOString(), expiry);
  first.advanceBy(1);
  assert.equal(first.now().toISOString(), "2025-06-01T12:00:00.001Z");
  assert.equal(second.now().toISOString(), expiry);
});
