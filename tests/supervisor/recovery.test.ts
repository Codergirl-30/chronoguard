import assert from "node:assert/strict";
import { fork, spawn } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { jobIdFor } from "../../src/orchestration/job.js";
import { inspectJob, startJob } from "../../src/orchestration/service.js";
import { inspectRepair, startRepair } from "../../src/repair/service.js";
import { repairId } from "../../src/repair/store.js";
import { supervise, type Event } from "../../src/supervisor/service.js";
import { inspectVerification, startVerification } from "../../src/verification/workflow.js";
import { detectionSpec, fakeSource, mockProposal, parsePrompt } from "../repair/fixtures.js";

const env = { TSX_DISABLE_CACHE: "1" };
const cli = fileURLToPath(new URL("../../src/supervisor/cli.ts", import.meta.url));
const crash = fileURLToPath(new URL("../orchestration/crash-worker.ts", import.meta.url));

async function runCli(job: string): Promise<{ code: number | null; summary: Awaited<ReturnType<typeof supervise>> }> {
  const child = spawn(process.execPath, ["--import", "tsx", cli, "--job", job], { env, shell: false, stdio: ["ignore", "pipe", "ignore"] });
  let output = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", chunk => {
    output += chunk;
    if (output.length > 32_768) child.kill("SIGKILL");
  });
  const timer = setTimeout(() => child.kill("SIGKILL"), 105_000);
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    return { code, summary: JSON.parse(output.trim().split(/\r?\n/).at(-1)!) };
  } finally { clearTimeout(timer); }
}

test("supervisor automatically recovers a killed detection worker without duplicate batches", { timeout: 150_000 }, async () => {
  const spec = detectionSpec();
  const id = jobIdFor(spec);
  const child = fork(crash, [JSON.stringify(spec)], { env, execArgv: ["--import", "tsx"], stdio: ["ignore", "ignore", "ignore", "ipc"] });
  const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => resolve({ code, signal }));
  });
  const ready = new Promise<string>(resolve => child.on("message", value => {
    const entry = value as { ready?: boolean; batchId?: string };
    if (entry.ready && entry.batchId) resolve(entry.batchId);
  }));
  const abort = new AbortController();
  try {
    const replayed = await Promise.race([ready, closed.then(() => { throw new Error("Crash worker closed early."); }),
      wait(45_000, undefined, { signal: abort.signal, ref: false }).then(() => { throw new Error("Crash worker missed its batch boundary."); })]);
    abort.abort();
    const running = await inspectJob(id);
    assert.equal(running.batchesCompleted, 1);
    assert.equal((await supervise([{ kind: "detection", id }])).outcomes[0].outcome, "active");
    assert.equal(child.kill("SIGKILL"), true);
    assert.equal((await closed).signal, "SIGKILL");
    const result = await runCli(`detection:${id}`);
    assert.equal(result.code, 0);
    assert.equal(result.summary.outcomes[0].outcome, "completed");
    const done = await inspectJob(id);
    assert.equal(done.attempts, 2);
    assert.deepEqual(done.batchIds.slice(0, 2), [running.batchIds[0], replayed]);
    assert.equal(new Set(done.batchIds).size, done.batchIds.length);
  } finally {
    abort.abort();
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await closed;
  }
});

test("restart retains retry budget, suppresses concurrent supervisors and ignores duplicate selections", { timeout: 120_000 }, async () => {
  const spec = detectionSpec(), job = { kind: "detection" as const, id: jobIdFor(spec) };
  await startJob(spec, { interruptAfter: 1 });
  const shutdown = new AbortController();
  let unblock!: () => void, mark!: () => void;
  const blocked = new Promise<void>(resolve => { unblock = resolve; });
  const launched = new Promise<void>(resolve => { mark = resolve; });
  const first = supervise([job, job], { signal: shutdown.signal, launch: async () => { mark(); await blocked; return "terminated"; } });
  await Promise.race([launched, first.then(result => { throw new Error(`Expected reservation: ${JSON.stringify(result)}`); })]);
  try {
    const concurrent = await supervise([job], { launch: async () => assert.fail("Duplicate worker launched") });
    assert.equal(concurrent.outcomes[0].outcome, "supervisor-active");
    shutdown.abort();
  } finally { unblock(); }
  const stopped = await first;
  assert.equal(stopped.duplicatesIgnored, 1);
  assert.equal(stopped.outcomes[0].outcome, "shutdown");
  const events: Event[] = [];
  const second = await supervise([job], { log: event => events.push(event), launch: async () => "deadline" });
  assert.equal(second.attemptsStarted, 2);
  assert.equal(second.outcomes[0].outcome, "retry-exhausted");
  assert.deepEqual(events.filter(event => event.event === "attempt").map(event => event.attempts), [2, 3]);
  assert.ok(events.some(event => event.event === "backoff"));
  const restarted = await runCli(`detection:${job.id}`);
  assert.equal(restarted.code, 1);
  assert.equal(restarted.summary.attemptsStarted, 0);
  assert.equal(restarted.summary.outcomes[0].outcome, "retry-exhausted");
  assert.equal((await inspectJob(job.id)).attempts, 1);
});

test("an unconfirmed termination permanently blocks automatic relaunch", async () => {
  const spec = detectionSpec(), job = { kind: "detection" as const, id: jobIdFor(spec) };
  await startJob(spec, { interruptAfter: 1 });
  const first = await supervise([job], { launch: async () => "termination-unconfirmed" });
  assert.equal(first.outcomes[0].outcome, "worker-unconfirmed");
  const next = await supervise([job], { launch: async () => assert.fail("Unsafe relaunch") });
  assert.equal(next.outcomes[0].outcome, "worker-unconfirmed");
  assert.equal(next.attemptsStarted, 0);
});

test("permanent and unavailable jobs never launch a worker", async () => {
  const spec = detectionSpec(), id = jobIdFor(spec);
  const failed = await startJob(spec, { onBatchComputed: async () => { throw new Error("Synthetic fixture failure"); } });
  assert.equal(failed.status, "failed");
  const outcomes = await supervise([{ kind: "detection", id }, { kind: "verification", id }], { launch: async () => assert.fail("Unexpected worker") });
  assert.deepEqual(outcomes.outcomes.map(row => row.outcome), ["permanent-failure", "damaged-or-unavailable"]);
  assert.equal(outcomes.attemptsStarted, 0);
});

test("offline worker finalizes persisted mock repair and verification, and blocks fresh provider work", { timeout: 180_000 }, async () => {
  const spec = detectionSpec();
  const detection = await startJob(spec);
  assert.equal(detection.status, "completed");
  let calls = 0;
  const repair = await startRepair(detection.jobId, "auth", { readSource: fakeSource, invoke: async prompt => {
    calls++;
    const data = parsePrompt(prompt);
    return { ok: true, value: { ...mockProposal(data), replacementSource: data.source.replace(" <= ", " < ") } };
  } }, { interruptAfter: 7 });
  assert.equal(repair.status, "interrupted");
  assert.equal(calls, 1);
  assert.equal(repair.summary.pendingVerification, 1);
  const recovered = await supervise([{ kind: "repair", id: repair.repairId }]);
  assert.equal(recovered.outcomes[0].outcome, "completed");
  assert.deepEqual((await inspectRepair(repair.repairId)).categories, repair.categories);

  const verification = await startVerification(repair.repairId, { interruptAfter: 4 });
  assert.equal(verification.status, "interrupted");
  const checked = await supervise([{ kind: "verification", id: verification.verificationId }]);
  assert.equal(checked.outcomes[0].outcome, "completed");
  assert.equal((await inspectVerification(verification.verificationId)).report?.verdict, "passed");

  const fresh = await startJob(detectionSpec());
  const waiting = await startRepair(fresh.jobId, "auth", { readSource: fakeSource, invoke: async () => assert.fail("Provider invoked") }, { interruptAfter: 3 });
  assert.equal(waiting.repairId, repairId(fresh.jobId));
  assert.equal(waiting.status, "interrupted");
  const blocked = await supervise([{ kind: "repair", id: waiting.repairId }]);
  assert.equal(blocked.outcomes[0].outcome, "offline-blocked");
  assert.deepEqual(await inspectRepair(waiting.repairId), waiting);
});

test("offline repair accounts for a reserved lost response without requesting a replacement", { timeout: 105_000 }, async () => {
  const detection = await startJob(detectionSpec());
  const job = await startRepair(detection.jobId, null, { readSource: fakeSource, invoke: async () => ({ ok: false, reason: "timeout" }) }, { interruptAfter: 5 });
  assert.deepEqual(job.categories[0].attempts, [{ status: "reserved" }]);
  const recovered = await supervise([{ kind: "repair", id: job.repairId }]);
  assert.equal(recovered.outcomes[0].outcome, "offline-blocked");
  const saved = await inspectRepair(job.repairId);
  assert.deepEqual(saved.categories[0].attempts, [{ status: "rejected", reason: "interrupted" }]);
  assert.deepEqual(saved.checkpoint?.nextNodes, ["invoke-auth-2"]);
});