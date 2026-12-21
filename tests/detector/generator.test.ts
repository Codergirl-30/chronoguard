import assert from "node:assert/strict";
import { test } from "node:test";
import { canonicalJson, identifyScenario } from "../../src/temporal/evidence.js";
import { generateScenarios, type SweepOptions } from "../../src/temporal/generator.js";
import { DEFAULT_ZONES, MAX_SCENARIOS, type ScenarioDraft } from "../../src/temporal/scenario.js";

const sweep: SweepOptions = { seed: 42, from: "2023-12-28", to: "2025-12-31", referenceDate: "2024-07-01" };

test("generation is deterministic and independent of requested zone order", () => {
  const cases = generateScenarios(sweep);
  assert.deepEqual(cases, generateScenarios({ ...sweep, timeZones: [...DEFAULT_ZONES].reverse() }));
  const changedSeed = generateScenarios({ ...sweep, seed: 43 });
  assert.notDeepEqual(cases.map(item => item.input), changedSeed.map(item => item.input));
  assert.equal(new Set(cases.map(item => item.id)).size, cases.length);
  assert.ok(cases.every(item => /^[a-f0-9]{64}$/.test(item.id) && item.seed === 42));
});

test("the sweep explores leap days, year boundaries, diverse month ends and all four zones", () => {
  const cases = generateScenarios(sweep);
  const billing = cases.filter(item => item.category === "billing");
  for (const prefix of ["2023-12-31", "2024-02-29", "2025-01-31", "2025-01-15", "2025-08-31"]) {
    assert.ok(billing.some(item => item.input.startedAt.startsWith(prefix)), prefix);
  }
  const scheduler = cases.filter(item => item.category === "scheduler");
  assert.deepEqual([...new Set(scheduler.map(item => item.timeZone))].sort(), [...DEFAULT_ZONES].sort());
  assert.ok(scheduler.some(item => item.timeZone === "Europe/London" && item.simulatedAt.startsWith("2024-10-26")));
  const auth = cases.filter(item => item.category === "auth").filter(item => item.simulatedAt.startsWith(sweep.referenceDate));
  assert.deepEqual(auth.map(item => Date.parse(item.simulatedAt) - Date.parse(item.input.expiresAt)).sort(), [-1, 0, 1]);
});

test("generation respects narrow ranges, caps and input validation", () => {
  const limited = generateScenarios({ ...sweep, limit: 20 });
  assert.equal(limited.length, 20);
  assert.equal(new Set(limited.map(item => item.category)).size, 3);
  const referenceDate = "2024-02-29";
  const oneDay = generateScenarios({ seed: 0, from: referenceDate, to: referenceDate, referenceDate, timeZones: ["UTC"] });
  assert.ok(oneDay.length > 0 && oneDay.every(item => item.simulatedAt.startsWith(referenceDate)));
  for (const [override, message] of [
    [{ from: "2025-02-29" }, /valid YYYY-MM-DD/],
    [{ to: "2023-12-27" }, /inclusive range/],
    [{ from: "1970-01-01" }, /inclusive range/],
    [{ referenceDate: "2026-01-01" }, /inside the range/],
    [{ limit: MAX_SCENARIOS + 1 }, /limit must/],
    [{ limit: 1.5 }, /limit must/],
    [{ seed: -1 }, /seed must/],
    [{ timeZones: [] }, /IANA zones/],
    [{ timeZones: ["Mars/Olympus"] }, /IANA zones/],
    [{ timeZones: ["+05:30"] }, /IANA zones/]
  ] as const) assert.throws(() => generateScenarios({ ...sweep, ...override }), message);
});

test("canonical serialization and IDs do not depend on object key order", () => {
  assert.equal(canonicalJson({ z: null, a: [{ y: false, b: true }] }), '{"a":[{"b":true,"y":false}],"z":null}');
  assert.equal(canonicalJson({ "é": 1, a: 2, "_": 3, A: 4, "😀": 5, "\ue000": 6 }),
    '{"A":4,"_":3,"a":2,"é":1,"😀":5,"\ue000":6}');
  assert.notEqual(canonicalJson([1, 2]), canonicalJson([2, 1]));
  assert.throws(() => canonicalJson(Number.NaN), TypeError);
  const simulatedAt = "2024-01-31T09:00:00.000Z";
  const a: ScenarioDraft = { category: "billing", timeZone: "UTC", simulatedAt, input: { startedAt: simulatedAt, monthsFromStart: 1 } };
  const b: ScenarioDraft = { simulatedAt, input: { monthsFromStart: 1, startedAt: simulatedAt }, timeZone: "UTC", category: "billing" };
  assert.equal(identifyScenario(5, a).id, identifyScenario(5, b).id);
  assert.notEqual(identifyScenario(5, a).id, identifyScenario(6, a).id);
});
