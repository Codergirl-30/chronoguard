import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { RUNTIME_DIRECTORY } from "../../src/orchestration/store.js";
import { REPO_ROOT } from "../../src/repair/native.js";
import { sha256, TARGET } from "../../src/repair/source.js";
import { identifyScenario } from "../../src/temporal/evidence.js";
import { admitAuth, AdmissionError, evaluateAuth } from "../../src/verification/auth-interpreter.js";
import { batch, planFor, type Material } from "../../src/verification/plan.js";
import { inspectVerification, resumeVerification, startVerification } from "../../src/verification/workflow.js";

const original = await readFile(join(REPO_ROOT, TARGET.auth), "utf8");
const fixed = original.replace(" <= ", " < ");
const id = () => randomBytes(32).toString("hex");
function material(candidate = fixed): Material {
  const at = "2025-06-01T12:00:00.000Z";
  const replay = identifyScenario(42, { category: "auth", timeZone: "UTC", simulatedAt: at, input: { expiresAt: at } });
  if (replay.category !== "auth") throw new Error("Test setup expects auth.");
  return { identity: { repairId: id(), proposalId: id(), originalHash: sha256(original), candidateHash: sha256(candidate), revision: "a".repeat(40),
    detectionId: id(), detectionHash: id() }, original, candidate, replay: [replay], detection: [replay] };
}

test("original is positive at expiry; candidate expression passes the three benchmark boundary vectors", () => {
  const input = material();
  const results = batch(input, planFor(input).stages.controls);
  assert.deepEqual(results.map(result => result.status), ["passed", "passed", "passed"]);
  assert.deepEqual(results.map(result => "actual" in result && [result.baseline, result.actual]), [[true, true], [true, false], [false, false]]);
  const equivalent = admitAuth(original.replace("clock.now().getTime() <= session.expiresAt.getTime()", "(session.expiresAt.getTime()) > (clock.now().getTime())"));
  assert.equal(evaluateAuth(equivalent, -2, -1), true);
  assert.equal(evaluateAuth(equivalent, -1, -1), false);
});

test("constant answers and the original defect cannot pass behavioral controls", () => {
  for (const candidate of [original, fixed.replace(/return .*;/, "return false;"), fixed.replace(/return .*;/, "return true;")]) {
    const input = material(candidate);
    assert.ok(batch(input, planFor(input).stages.controls).some(result => result.status === "failed" && result.reason === "candidate-mismatch"));
  }
});

test("unsupported syntax, capabilities, invalid receivers and AST budgets fail closed", () => {
  for (const expression of ["Date.now() < 1", "clock['now']().getTime() < 1", "clock.now(1).getTime() < 1", "session.expiresAt.getTime.call(null) < 1",
    "false && process.exit()", "globalThis.process !== 0", "clock.now()?.getTime() < 1", "session.expiresAt < 1", "clock.now().getTime() < '2'",
    "Function('return true')()", "(session.expiresAt = clock.now(), true)", "clock.now().getTime() == 1"] ) {
    assert.throws(() => admitAuth(fixed.replace(/return .*;/, () => `return ${expression};`)), AdmissionError, expression);
  }
  assert.throws(() => admitAuth(fixed + "\nwhile (true) {}"), AdmissionError);
  assert.throws(() => admitAuth(fixed.replace(/return .*;/, "return ;\n if (")), { reason: "parse-error" });
  assert.throws(() => admitAuth(fixed.replace(/return .*;/, `return ${"(".repeat(25)}true${")".repeat(25)};`)), { reason: "ast-budget" });
  assert.throws(() => admitAuth(" ".repeat(8193)), { reason: "source-limit" });
  assert.throws(() => evaluateAuth(admitAuth(fixed), NaN, 0), /invalid-instant/);
});

test("malformed, duplicate and unbound evidence and candidate hash changes fail closed", () => {
  const input = material();
  for (const changed of [
    { ...input, candidate: input.candidate + "\n" },
    { ...input, detection: [] },
    { ...input, replay: [...input.replay, ...input.replay] },
    { ...input, replay: [{ ...input.replay[0], simulatedAt: "invalid" }] },
    { ...input, detection: [{ ...input.detection[0], id: id() }] }
  ]) assert.throws(() => planFor(changed), /verification material|scenario evidence/);
});

test("Omega persists a batch checkpoint and resumes with stable unduplicated evidence", async t => {
  const input = material();
  const uninterrupted = material();
  const plan = planFor(input);
  t.after(async () => {
    for (const job of [plan.id, planFor(uninterrupted).id]) for (const suffix of ["", "-wal", "-shm", "-journal"]) {
      await rm(join(RUNTIME_DIRECTORY, `${job}.sqlite${suffix}`), { force: true });
    }
  });
  const load = async () => input;
  const stopped = await startVerification(input.identity.repairId, { load, interruptAfter: 4 });
  assert.equal(stopped.status, "interrupted");
  assert.deepEqual(stopped.checkpoint?.nextNodes, ["replay-0"]);
  assert.equal(stopped.receipts.length, 1);
  assert.deepEqual(await inspectVerification(plan.id), stopped);
  const changed = { ...input, identity: { ...input.identity, candidateHash: sha256(original) }, candidate: original };
  await assert.rejects(resumeVerification(plan.id, { load: async () => changed }), /inputs changed/);
  const done = await resumeVerification(plan.id, { load });
  assert.equal(done.status, "completed");
  assert.equal(done.checkpoint?.phase, "finished");
  assert.equal(done.runs, 2);
  assert.equal(done.receipts[0].id, stopped.receipts[0].id);
  assert.equal(new Set(done.receipts.map(receipt => receipt.id)).size, 6);
  assert.deepEqual(done.report, { verdict: "passed", reason: null, planned: 101, passed: 101, failed: 0, unsupported: 0, notRun: 0 });
  const straight = await startVerification(uninterrupted.identity.repairId, { load: async () => uninterrupted });
  assert.deepEqual(done.receipts.map(receipt => receipt.results), straight.receipts.map(receipt => receipt.results));
  assert.deepEqual(await inspectVerification(plan.id), done);
  await assert.rejects(startVerification(input.identity.repairId, { load }), /already exists/);
  await assert.rejects(resumeVerification(plan.id, { load }), /not resumable/);
});

test("unsupported candidate is recorded with zero verified cases", async t => {
  const input = material(fixed.replace(/return .*;/, "return Date.now() < 0;"));
  const { id: job } = planFor(input);
  t.after(async () => {
    for (const suffix of ["", "-wal", "-shm", "-journal"]) await rm(join(RUNTIME_DIRECTORY, `${job}.sqlite${suffix}`), { force: true });
  });
  const done = await startVerification(input.identity.repairId, { load: async () => input });
  assert.deepEqual(done.report, { verdict: "unsupported", reason: "candidate:unsupported-syntax", planned: 101, passed: 0, failed: 0, unsupported: 0, notRun: 101 });
});
