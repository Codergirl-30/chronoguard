import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { campaignId, partitions, type CampaignConfig } from "../../src/campaign/plan.js";
import { inspectCampaign, resumeCampaign, startCampaign, type Dependencies } from "../../src/campaign/service.js";
import { childRecord } from "../../src/campaign/children.js";
import { openJobStore, RUNTIME_DIRECTORY } from "../../src/orchestration/store.js";
import { inspectJob } from "../../src/orchestration/service.js";
import { inspectRepair } from "../../src/repair/service.js";
import { repairId } from "../../src/repair/store.js";
import { fakeSource, mockProposal, parsePrompt } from "../repair/fixtures.js";

function setup(t: TestContext, changes: Partial<CampaignConfig> = {}) {
  const config: CampaignConfig = { revision: randomBytes(20).toString("hex"), mode: "mock", requestBudget: 3,
    firstYear: 2027, years: 2, seed: 42, limit: 125, ...changes };
  const id = campaignId(config), plan = partitions(config);
  const files = new Set([id, ...plan.flatMap(part => [part.id, repairId(part.id)])]);
  t.after(async () => {
    for (const job of files) for (const suffix of ["", "-wal", "-shm", "-journal"]) await rm(join(RUNTIME_DIRECTORY, `${job}.sqlite${suffix}`), { force: true });
  });
  const calls: string[] = [];
  const deps: Dependencies = { readSource: fakeSource, ...(config.mode === "mock" ? { provider: { mode: "mock", invoke: async prompt => {
    const data = parsePrompt(prompt);
    calls.push(data.category);
    const response = mockProposal(data);
    if (data.category === "auth") response.replacementSource = data.source.replace(" <= ", " < ");
    return { ok: true, value: response };
  } } } : {}) };
  return { config, id, plan, deps, calls, files };
}

test("real Omega campaign reconciles detection and repair without replaying completed work", async t => {
  const { config, id, plan, deps, calls, files } = setup(t);
  const crashed = await startCampaign(config, deps, { afterChild: async action => { if (action === "detect-0") throw new Error("injected checkpoint loss"); } });
  assert.equal(crashed.status, "failed");
  assert.equal(crashed.completedPartitions.length, 0);
  assert.equal((await inspectJob(plan[0].id)).status, "completed");
  let repairJob = "";
  const afterRepair = await resumeCampaign(id, deps, { afterChild: async (action, child) => {
    if (action === "repair-0") { repairJob = child; throw new Error("injected parent checkpoint loss"); }
  } });
  assert.equal(afterRepair.status, "failed");
  assert.equal(afterRepair.reason, "stage-failed:repair-0");
  assert.equal(afterRepair.repairCheckpoints.length, 0);
  assert.equal((await inspectRepair(repairJob)).status, "completed");
  assert.deepEqual(calls, ["auth", "billing", "scheduler"]);
  const afterVerification = await resumeCampaign(id, deps, { afterChild: async (action, child) => {
    if (action === "verify") { files.add(child); throw new Error("injected verification barrier loss"); }
  } });
  assert.equal(afterVerification.status, "failed");
  assert.ok(afterVerification.plannedVerification?.id);
  assert.equal(afterVerification.verification, null);
  const done = await resumeCampaign(id, deps);
  assert.equal(done.verification?.id, afterVerification.plannedVerification.id);
  assert.equal(done.status, "completed");
  assert.deepEqual(done.remainingPartitions, []);
  assert.equal(done.completedPartitions.length, 2);
  assert.equal(done.coverage.uniqueScenarios, done.coverage.passing + done.coverage.mismatches + done.coverage.unsupported + done.coverage.executionErrors);
  assert.equal(done.coverage.mismatches, done.coverage.reproductions.length);
  assert.equal(new Set(done.coverage.reproductions.map(row => row.fingerprint)).size, done.coverage.reproductions.length);
  assert.equal(done.verification?.report.verdict, "passed");
  assert.equal(done.unresolved.length, 2);
  assert.ok(done.unresolved.every(row => row.verificationStatus === "unsupported" && !row.applied));
  assert.equal(done.checkpoint?.phase, "finished");
  assert.ok(done.completedAt && done.elapsedMs >= 0);
  assert.equal(done.recovery.length, 3);
  assert.deepEqual(done.reconciled.map(row => row.kind), ["detection", "repair", "verification"]);
  assert.deepEqual(calls, ["auth", "billing", "scheduler"]);
  assert.deepEqual(await inspectCampaign(id), done);
  await assert.rejects(resumeCampaign(id, deps), /completed/);
});

test("request budget survives a lost parent checkpoint; denied requests never call the adapter", async t => {
  const { config, id, deps, calls } = setup(t, { years: 1, requestBudget: 1 });
  deps.provider = { mode: "mock", invoke: async prompt => {
    calls.push(parsePrompt(prompt).category);
    return { ok: false, reason: "provider-failed" };
  } };
  const stopped = await startCampaign(config, deps, { afterChild: async action => { if (action === "repair-0") throw new Error("lost parent barrier"); } });
  assert.equal(stopped.status, "failed");
  assert.equal(stopped.provider.reserved, 1);
  const done = await resumeCampaign(id, deps);
  assert.equal(done.status, "completed");
  assert.deepEqual(calls, ["auth"]);
  assert.equal(done.provider.remaining, 0);
  assert.ok(done.repairs.every(row => row.providerStatuses.includes("budget-exhausted")));
  assert.equal(done.verification, null);
});

test("offline drain, duplicate ownership, source validation and damaged checkpoint fail closed", async t => {
  const { config, id, deps, plan } = setup(t, { mode: "offline", requestBudget: 0 });
  const drain = new AbortController();
  let reached!: () => void;
  let release!: () => void;
  const barrier = new Promise<void>(resolve => { reached = resolve; });
  const proceed = new Promise<void>(resolve => { release = resolve; });
  await assert.rejects(startCampaign({ ...config, revision: "invalid" }, deps), /configuration/);
  const running = startCampaign(config, deps, { signal: drain.signal, afterChild: async () => { reached(); await proceed; } });
  try {
    const first = await Promise.race([barrier.then(() => "child"), running.then(result => result.status)]);
    assert.equal(first, "child");
    await assert.rejects(resumeCampaign(id, deps), /live worker/);
    await assert.rejects(startCampaign(config, deps), /already exists/);
    drain.abort();
  } finally { release(); }
  const paused = await running;
  assert.equal(paused.status, "interrupted");
  assert.equal(paused.completedPartitions.length, 1);
  assert.equal(await childRecord(plan[1].id), undefined);
  const done = await resumeCampaign(id, deps);
  assert.equal(done.status, "completed");
  assert.equal(done.provider.reserved, 0);
  assert.equal(done.recovery[0].reason, "interrupted");
  const store = await openJobStore(id, false);
  try { await store.saveIf(id, row => ({ ...row!, metadata: { ...row!.metadata, checksum: "damaged" } })); }
  finally { store.close(); }
  await assert.rejects(inspectCampaign(id), /corrupt campaign checkpoint/);
  await assert.rejects(resumeCampaign(id, deps), /corrupt campaign checkpoint/);
});

test("a terminated process leaves a charged, unconfirmed provider reservation", { timeout: 90_000 }, async t => {
  const { config, id, deps, calls } = setup(t, { years: 1, requestBudget: 1 });
  const probe = fileURLToPath(new URL("./crash-worker.ts", import.meta.url));
  const child = spawn(process.execPath, ["--import", "tsx", probe, JSON.stringify(config)], {
    stdio: "ignore", env: { ...process.env, TSX_DISABLE_CACHE: "1" }, timeout: 60_000
  });
  const exit = await new Promise<number | null>((resolve, reject) => { child.once("error", reject); child.once("exit", resolve); });
  assert.equal(exit, 91);
  const interrupted = await inspectCampaign(id);
  assert.equal(interrupted.status, "interrupted");
  assert.equal(interrupted.provider.attempts[0].result, "reserved");
  assert.equal(interrupted.provider.remaining, 0);
  const done = await resumeCampaign(id, deps);
  assert.equal(done.status, "completed");
  assert.equal(done.recovery[0].reason, "worker-terminated");
  assert.equal(done.provider.attempts[0].result, "reserved");
  assert.ok(done.repairs.find(row => row.category === "auth")?.providerStatuses.includes("interrupted"));
  assert.deepEqual(calls, []);
});

test("provider admission is explicit and failed recovery attempts are bounded", async t => {
  const { config, deps, id } = setup(t, { years: 1 });
  await assert.rejects(startCampaign(config, { readSource: fakeSource }), /explicit authorization/);
  const fault = { afterChild: async () => { throw new Error("private subprocess details must not escape"); } };
  let report = await startCampaign(config, deps, fault);
  for (let i = 1; i < 6; i++) report = await resumeCampaign(id, deps, fault);
  assert.equal(report.runs, 6);
  assert.equal(report.status, "failed");
  assert.doesNotMatch(JSON.stringify(report), /private subprocess details/);
  await assert.rejects(resumeCampaign(id, deps), /recovery budget is exhausted/);
});
