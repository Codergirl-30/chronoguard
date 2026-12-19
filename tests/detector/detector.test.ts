import assert from "node:assert/strict";
import { test } from "node:test";
import { detectScenarios, executeFixture } from "../../src/temporal/detector.js";
import { identifyScenario, recordFailure } from "../../src/temporal/evidence.js";
import { generateScenarios } from "../../src/temporal/generator.js";
import { evaluateOracle } from "../../src/temporal/oracle.js";
import { MAX_SCENARIOS } from "../../src/temporal/scenario.js";

const billing = (startedAt: string, monthsFromStart = 1) => identifyScenario(42, {
  category: "billing", timeZone: "UTC", simulatedAt: startedAt, input: { startedAt, monthsFromStart }
});
const job = (lastRunAt: string, timeZone: string) => identifyScenario(42, {
  category: "scheduler", timeZone, simulatedAt: lastRunAt, input: { lastRunAt }
});
const expiry = "2025-06-01T12:00:00.000Z";
const auth = (simulatedAt: string) => identifyScenario(42, {
  category: "auth", timeZone: "UTC", simulatedAt, input: { expiresAt: expiry }
});
const supported = (expected: string | boolean) => ({ status: "supported", expected });

test("billing oracle applies Gregorian clamping without changing the original time", () => {
  assert.deepEqual(evaluateOracle(billing("2024-01-31T12:30:00.075Z")), supported("2024-02-29T12:30:00.075Z"));
  assert.deepEqual(evaluateOracle(billing("2025-01-31T12:30:00.075Z")), supported("2025-02-28T12:30:00.075Z"));
  assert.deepEqual(evaluateOracle(billing("2099-12-31T10:20:30.000Z", 2)), supported("2100-02-28T10:20:30.000Z"));
  assert.deepEqual(evaluateOracle(billing("1999-12-31T10:20:30.000Z", 2)), supported("2000-02-29T10:20:30.000Z"));
  assert.deepEqual(evaluateOracle(billing("2025-12-31T10:20:30.000Z")), supported("2026-01-31T10:20:30.000Z"));
  assert.deepEqual(evaluateOracle(billing("2025-02-29T10:20:30.000Z")), { status: "unsupported", reason: "invalid-simulated-timestamp" });
});

test("scheduler oracle preserves wall time in shifting and fixed-offset zones", () => {
  assert.deepEqual(evaluateOracle(job("2025-03-08T14:00:00.125Z", "America/New_York")), supported("2025-03-09T13:00:00.125Z"));
  assert.deepEqual(evaluateOracle(job("2025-10-25T08:00:00.000Z", "Europe/London")), supported("2025-10-26T09:00:00.000Z"));
  assert.deepEqual(evaluateOracle(job("2025-03-08T03:30:00.000Z", "Asia/Kolkata")), supported("2025-03-09T03:30:00.000Z"));
  assert.deepEqual(evaluateOracle(job("2025-03-08T09:00:00.000Z", "UTC")), supported("2025-03-09T09:00:00.000Z"));
});

test("auth oracle treats the expiry instant as excluded", () => {
  assert.deepEqual(evaluateOracle(auth("2025-06-01T11:59:59.999Z")), supported(true));
  assert.deepEqual(evaluateOracle(auth(expiry)), supported(false));
  assert.deepEqual(evaluateOracle(auth("2025-06-01T12:00:00.001Z")), supported(false));
});

test("unsupported local gaps, folds and zones are not invoked or counted as bugs", () => {
  const report = detectScenarios([
    job("2025-03-08T07:30:00.000Z", "America/New_York"), // next day's 02:30 does not exist
    job("2025-11-01T05:30:00.000Z", "America/New_York"), // next day's 01:30 has two instants
    job("2025-11-01T05:30:00.000Z", "Mars/Olympus")
  ], () => assert.fail("unsupported case must not run"));
  assert.deepEqual(report.summary, { totalScenarios: 3, passedScenarios: 0, failedScenarios: 0, executionErrors: 0, unsupportedScenarios: 3 });
  assert.deepEqual(report.unsupported.map(item => item.reason), ["nonexistent-local-time", "ambiguous-local-time", "unsupported-timezone"]);
  assert.deepEqual(report.failureGroups, []);
});

test("execution errors are separate from mismatches and do not stop later cases", () => {
  const broken = billing("2024-01-15T09:00:00.000Z");
  const scenarios = [broken, auth(expiry), auth("2025-06-01T11:59:59.999Z")];
  const report = detectScenarios(scenarios, scenario => {
    if (scenario.id === broken.id) throw new TypeError("fixture exception detail");
    return executeFixture(scenario);
  });
  assert.deepEqual(report.summary, { totalScenarios: 3, passedScenarios: 1, failedScenarios: 1, executionErrors: 1, unsupportedScenarios: 0 });
  const [error, mismatch] = report.failureGroups.map(group => group.reproductions[0]);
  assert.equal(error.status, "execution-error");
  assert.ok(error.status === "execution-error" && error.stage === "fixture" && error.errorKind === "TypeError");
  assert.equal(error.expected, "2024-02-15T09:00:00.000Z");
  assert.equal(error.actual, null);
  assert.equal(mismatch.status, "mismatch");
  assert.ok(!JSON.stringify(report).includes("fixture exception detail"));
  assert.throws(() => detectScenarios(Array(MAX_SCENARIOS + 1).fill(broken)), /Cannot execute/);
});

test("deduplication retains distinct reproductions and fingerprints change with the outcome", () => {
  const common = billing("2025-01-31T09:00:00.000Z");
  const leap = billing("2024-01-31T09:00:00.000Z");
  const report = detectScenarios([common, leap, common]);
  const [group] = report.failureGroups;
  assert.equal(report.summary.failedScenarios, 3);
  assert.equal(report.failureGroups.length, 1);
  assert.deepEqual(group.reproductions.map(item => item.scenario.id), [common.id, leap.id]);
  assert.equal(new Set(group.reproductions.map(item => item.fingerprint)).size, 2);
  assert.match(group.fingerprint, /^[a-f0-9]{64}$/);
  const changed = recordFailure(common, { status: "mismatch", expected: "2025-02-28T09:00:00.000Z", actual: "2025-03-04T09:00:00.000Z" });
  assert.notEqual(group.reproductions[0].fingerprint, changed.fingerprint);
});

test("a reproducible sweep discovers all three seeded defect categories and passing controls", () => {
  const options = { seed: 42, from: "2024-01-01", to: "2025-12-31", referenceDate: "2024-07-01" };
  const report = detectScenarios(generateScenarios(options));
  assert.equal(JSON.stringify(report), JSON.stringify(detectScenarios(generateScenarios(options))));
  const counts = report.summary;
  assert.equal(counts.totalScenarios, counts.passedScenarios + counts.failedScenarios + counts.executionErrors + counts.unsupportedScenarios);
  assert.ok(counts.passedScenarios > 0 && counts.unsupportedScenarios > 0);
  assert.equal(counts.executionErrors, 0);
  assert.deepEqual(report.failureGroups.map(group => group.category).sort(), ["auth", "billing", "scheduler"]);
  for (const group of report.failureGroups) {
    assert.ok(group.reproductions.length > 1);
    assert.ok(group.reproductions.every(item => item.status === "mismatch" && item.scenario.seed === 42 && item.actual !== item.expected));
  }
  const scheduler = report.failureGroups.find(group => group.category === "scheduler");
  assert.deepEqual([...new Set(scheduler?.reproductions.map(item => item.scenario.timeZone))].sort(), ["America/New_York", "Europe/London"]);
});
