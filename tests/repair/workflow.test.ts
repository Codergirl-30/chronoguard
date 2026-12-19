import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { jobIdFor, reportReference } from "../../src/orchestration/job.js";
import { startJob } from "../../src/orchestration/service.js";
import { inspectRepair, resumeRepair, startRepair, type RepairDependencies } from "../../src/repair/service.js";
import { repairId } from "../../src/repair/store.js";
import { CATEGORIES } from "../../src/repair/source.js";
import { detectScenarios } from "../../src/temporal/detector.js";
import { generateScenarios } from "../../src/temporal/generator.js";
import { cleanRepair, detectionSpec, fakeSource, mockProposal, parsePrompt, revision, sweep } from "./fixtures.js";

const expected = detectScenarios(generateScenarios(sweep));
const fakeDetection = async (id: string) => ({ revision, evidenceHash: reportReference(id, expected).evidenceFingerprint, groups: expected.failureGroups });
const randomId = () => randomBytes(32).toString("hex");
const success: RepairDependencies["invoke"] = async prompt => ({ ok: true, value: mockProposal(parsePrompt(prompt)) });

test("Omega consumes a real completed detection job and preserves the original fixtures", async t => {
  const spec = detectionSpec();
  const detectionId = jobIdFor(spec);
  t.after(() => cleanRepair(detectionId, spec));
  const snapshotsBefore = await Promise.all(CATEGORIES.map(category => fakeSource(category, spec.sourceRevision)));
  assert.equal((await startJob(spec)).status, "completed");
  const calls: string[] = [];
  const result = await startRepair(detectionId, null, { readSource: fakeSource, invoke: async prompt => {
    const data = parsePrompt(prompt);
    calls.push(data.category);
    assert.ok(!prompt.includes("process.env"));
    assert.equal(data.revision, spec.sourceRevision);
    return success(prompt);
  } });
  assert.equal(result.status, "completed");
  assert.deepEqual(calls, CATEGORIES);
  assert.deepEqual(result.summary, { categories: 3, attempts: 3, pendingVerification: 3, withoutProposal: 0 });
  assert.equal(result.checkpoint?.phase, "finished");
  assert.deepEqual(await inspectRepair(result.repairId), result);
  await assert.rejects(startRepair(detectionId, "auth", { readSource: fakeSource, invoke: success }), /already exists/);
  await assert.rejects(resumeRepair(result.repairId, { readSource: fakeSource, invoke: success }), /already completed/);
  assert.deepEqual(await Promise.all(CATEGORIES.map(category => fakeSource(category, spec.sourceRevision))), snapshotsBefore);
});

test("recovery from a persisted valid result never invokes the model again for that category", async t => {
  const id = randomId();
  t.after(() => cleanRepair(id));
  const calls: string[] = [];
  const deps: RepairDependencies = { loadDetection: fakeDetection, readSource: fakeSource, invoke: async prompt => {
    calls.push(parsePrompt(prompt).category); return success(prompt);
  } };
  const stopped = await startRepair(id, null, deps, { interruptAfter: 7 });
  assert.equal(stopped.status, "interrupted");
  assert.equal(stopped.summary.pendingVerification, 1);
  assert.deepEqual(stopped.checkpoint?.nextNodes, ["invoke-auth-2"]);
  const resumed = await resumeRepair(repairId(id), deps);
  assert.equal(resumed.status, "completed");
  assert.equal(resumed.run, 2);
  assert.deepEqual(calls, CATEGORIES);
  assert.deepEqual(stopped.categories[0], resumed.categories[0]);
});

test("a lost provider response consumes the reservation and recovery makes only one more attempt", async t => {
  const id = randomId();
  t.after(() => cleanRepair(id));
  const calls: Record<string, number> = {};
  const deps: RepairDependencies = { loadDetection: fakeDetection, readSource: fakeSource, invoke: async prompt => {
    const { category } = parsePrompt(prompt);
    calls[category] = (calls[category] ?? 0) + 1;
    return category === "auth" ? { ok: false, reason: "timeout" } : success(prompt);
  } };
  const stopped = await startRepair(id, null, deps, { interruptAfter: 5 });
  assert.deepEqual(stopped.categories[0].attempts, [{ status: "reserved" }]);
  const resumed = await resumeRepair(repairId(id), deps);
  assert.equal(resumed.status, "completed");
  assert.equal(calls.auth, 2);
  assert.deepEqual(resumed.categories[0].attempts, [{ status: "rejected", reason: "interrupted" }, { status: "rejected", reason: "timeout" }]);
});

test("single-category live-smoke graph reserves at most one attempt and rejects stale source identities", async t => {
  const id = randomId();
  t.after(() => cleanRepair(id));
  let reads = 0, calls = 0;
  const smoke = await startRepair(id, "auth", {
    loadDetection: fakeDetection,
    readSource: async (category, rev) => fakeSource(category, ++reads === 3 ? "2".repeat(40) : rev),
    invoke: async () => { calls++; return { ok: true, value: {} }; }
  });
  assert.equal(smoke.status, "completed");
  assert.equal(calls, 1);
  assert.deepEqual(smoke.categories[0].attempts, [{ status: "rejected", reason: "source-changed" }]);
});
