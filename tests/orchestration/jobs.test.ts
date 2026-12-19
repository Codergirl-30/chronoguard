import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomBytes } from "node:crypto";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { jobIdFor, type JobSpec } from "../../src/orchestration/job.js";
import { inspectJob, resumeJob, startJob } from "../../src/orchestration/service.js";
import { openJobStore, RUNTIME_DIRECTORY } from "../../src/orchestration/store.js";
import { detectScenarios } from "../../src/temporal/detector.js";
import { generateScenarios } from "../../src/temporal/generator.js";

const sweep = { seed: 42, from: "2027-01-01", to: "2028-12-31", referenceDate: "2027-07-01", limit: 125 };
const fixtureSpec = (): JobSpec => ({ ...sweep, sourceRevision: randomBytes(20).toString("hex"), batchSize: 20 });
const expected = detectScenarios(generateScenarios(sweep));

async function clean(id: string) {
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    await rm(join(RUNTIME_DIRECTORY, `${id}.sqlite${suffix}`), { force: true });
  }
}

test("Omega completes, persists the final checkpoint, and matches the unbatched detector", async t => {
  const spec = fixtureSpec();
  const id = jobIdFor(spec);
  t.after(() => clean(id));
  const completed = await startJob(spec);
  assert.equal(completed.jobId, id);
  assert.equal(completed.status, "completed");
  assert.equal(completed.checkpoint?.phase, "finished");
  assert.deepEqual(completed.report, expected);
  assert.equal(completed.batchesCompleted, 7);
  assert.match(completed.evidenceFingerprint ?? "", /^[a-f0-9]{64}$/);
  const store = await openJobStore(id, false);
  try {
    const record = await store.get(id);
    assert.equal(record?.run.checkpoints[0]?.id, completed.checkpoint?.id);
    assert.deepEqual(record?.run.output, { jobId: id, summary: expected.summary, evidenceFingerprint: completed.evidenceFingerprint });
  } finally { store.close(); }
  assert.deepEqual(await inspectJob(id), completed);
  await assert.rejects(startJob(spec), /already exists/);
  await assert.rejects(resumeJob(id), /already completed/);
});

test("a bounded drain persists progress and resume completes without duplicating evidence", async t => {
  const spec = { ...fixtureSpec(), limit: 1000, from: "2027-06-15", to: "2027-06-15", referenceDate: "2027-06-15" };
  const id = jobIdFor(spec);
  t.after(() => clean(id));
  const interrupted = await startJob(spec, { interruptAfter: 1 });
  assert.equal(interrupted.status, "interrupted");
  assert.equal(interrupted.interruption, "requested");
  assert.equal(interrupted.batchesCompleted, 1);
  assert.equal(interrupted.checkpoint?.phase, "after_superstep");
  // The final batch branches directly to aggregation despite the much larger limit.
  assert.deepEqual(interrupted.checkpoint?.nextNodes, ["aggregate"]);
  assert.deepEqual(await inspectJob(id), interrupted);
  const resumed = await resumeJob(id);
  assert.equal(resumed.status, "completed");
  assert.equal(resumed.attempts, 2);
  assert.equal(resumed.resumed, true);
  assert.deepEqual(resumed.batchIds, interrupted.batchIds);
  assert.equal(resumed.batchesCompleted, 1);
  assert.deepEqual(resumed.report, detectScenarios(generateScenarios(spec)));
});

test("a killed worker replays its uncommitted batch, rejects a concurrent worker and produces identical evidence", { timeout: 75_000 }, async t => {
  const spec = fixtureSpec();
  const id = jobIdFor(spec);
  t.after(() => clean(id));
  const child = fork(fileURLToPath(new URL("./crash-worker.ts", import.meta.url)), [JSON.stringify(spec)], {
    execArgv: ["--import", "tsx"], env: { TSX_DISABLE_CACHE: "1" }, stdio: ["ignore", "ignore", "inherit", "ipc"]
  });
  const exit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(resolve => {
    child.once("exit", (code, signal) => resolve({ code, signal }));
    child.once("error", () => resolve({ code: null, signal: null }));
  });
  try {
    const message = await Promise.race([
      new Promise<{ batchId: string }>(resolve => child.once("message", value => resolve(value as { batchId: string }))),
      exit.then(result => { throw new Error(`Crash fixture exited before its checkpoint: ${JSON.stringify(result)}`); }),
      delay(45_000, undefined, { ref: false }).then(() => { throw new Error("Crash fixture did not reach its batch boundary."); })
    ]);
    const running = await inspectJob(id);
    assert.equal(running.status, "running");
    assert.equal(running.batchesCompleted, 1);
    assert.deepEqual(running.checkpoint?.nextNodes, ["batch-1"]);
    await assert.rejects(resumeJob(id), /owned by a live worker/);
    assert.equal(child.kill("SIGKILL"), true);
    assert.equal((await exit).signal, "SIGKILL");
    const stopped = await inspectJob(id);
    assert.equal(stopped.status, "interrupted");
    assert.equal(stopped.interruption, "worker-terminated");
    assert.equal(stopped.checkpoint?.id, running.checkpoint?.id);
    const replayed: string[] = [];
    const resumed = await resumeJob(id, { onBatchComputed: async batch => { replayed.push(batch.id); } });
    assert.equal(resumed.status, "completed");
    assert.equal(resumed.attempts, 2);
    assert.equal(replayed[0], message.batchId);
    assert.deepEqual(resumed.batchIds, [...running.batchIds, ...replayed]);
    assert.equal(new Set(resumed.batchIds).size, resumed.batchesCompleted);
    assert.deepEqual(resumed.report, expected);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exit;
  }
});

test("a failed batch retains the last good checkpoint and resumes deterministically", async t => {
  const spec = fixtureSpec();
  const id = jobIdFor(spec);
  t.after(() => clean(id));
  const failed = await startJob(spec, { onBatchComputed: async batch => {
    if (batch.index === 1) throw new Error("Synthetic batch failure.");
  } });
  assert.equal(failed.status, "failed");
  assert.equal(failed.failure, "omega-failed");
  assert.deepEqual(failed.checkpoint?.nextNodes, ["batch-1"]);
  assert.equal(failed.batchesCompleted, 1);
  const resumed = await resumeJob(id);
  assert.equal(resumed.status, "completed");
  assert.deepEqual(resumed.report, expected);
  assert.equal(resumed.batchIds[0], failed.batchIds[0]);
});

test("invalid identifiers, missing jobs and damaged persisted state fail closed", async t => {
  await assert.rejects(inspectJob("../job.sqlite"), /64 lowercase hexadecimal/);
  await assert.rejects(resumeJob("f".repeat(64)), /Unknown job ID/);
  const spec = fixtureSpec();
  await assert.rejects(startJob({ ...spec, sourceRevision: "not-a-revision" }), /Git object ID/);
  await assert.rejects(startJob(spec, { interruptAfter: 0 }), /interrupt-after/);
  const id = jobIdFor(spec);
  t.after(() => clean(id));
  const interrupted = await startJob(spec, { interruptAfter: 1 });
  assert.equal(interrupted.status, "interrupted");
  const store = await openJobStore(id, false);
  try {
    await store.saveIf(id, record => record && ({ ...record, metadata: { ...record.metadata, integrity: "damaged" } }));
  } finally { store.close(); }
  await assert.rejects(inspectJob(id), /corrupt/);
  await assert.rejects(resumeJob(id), /corrupt/);
});
