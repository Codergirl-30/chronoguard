import assert from "node:assert/strict";
import { test } from "node:test";
import { backlogCases, checkBacklogCase } from "../../src/mission/temporal-backlog-evidence.js";
import { backlogRunId } from "../../src/mission/iso-week-workflow.js";

for (const entry of backlogCases) test(`${entry.id}: reproduces the report and refines the rejected draft`, () => {
  const baseline = checkBacklogCase(entry, false);
  const candidate = checkBacklogCase(entry, true);
  assert.ok(baseline.mismatches > 0);
  assert.equal(candidate.mismatches, 0);
  assert.equal(candidate.oracleFingerprint, baseline.oracleFingerprint);
  assert.equal(candidate.decisions[0]?.verdict, "rejected");
  assert.notEqual(candidate.decisions[0]?.counterexample?.expected, candidate.decisions[0]?.counterexample?.actual);
  assert.equal(candidate.decisions[1]?.verdict, "checked");
  assert.equal(candidate.decisions[1]?.counterexample, null);
  for (const { input, reported } of entry.vectors) {
    if (reported !== undefined) assert.equal(baseline.observations.find(row => row.input === input)?.actual, reported);
  }
});

test("backlog receipt IDs are unique and unregistered cases are not executable", () => {
  const ids = backlogCases.map(entry => backlogRunId(entry.id));
  assert.equal(new Set(ids).size, backlogCases.length);
  for (const id of ids) assert.match(id, /^[a-f0-9]{64}$/);
  assert.throws(() => backlogRunId("not-in-manifest"), /Unknown temporal backlog case/);
});
