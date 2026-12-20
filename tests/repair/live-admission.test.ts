import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type * as Admission from "../../src/repair/live-admission.js";
import type * as Campaign from "../../src/campaign/service.js";
import type * as Repair from "../../src/repair/service.js";
import type * as Jobs from "../../src/orchestration/store.js";
import { runNative, platformEnvironment, REPO_ROOT } from "../../src/repair/native.js";
import { partitions, campaignId } from "../../src/campaign/plan.js";
import { schedule, watchId, type Config } from "../../src/night-watch/plan.js";
import { encode } from "../../src/night-watch/store.js";
import { repairId } from "../../src/repair/store.js";
import { fakeSource, mockProposal, parsePrompt } from "./fixtures.js";

const standalone = { campaignId: null };
const id = (digit: string) => digit.repeat(64);
const confirmed = { ok: true, value: {}, termination: "confirmed" } as const;

async function isolated(t: TestContext) {
  const scratch = join(REPO_ROOT, ".chronoguard-runtime");
  await mkdir(scratch, { recursive: true });
  const folder = await mkdtemp(join(scratch, "live-gate-test-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  // Test the real fixed-path gate without introducing a production override or touching a real hold.
  await cp(join(REPO_ROOT, "src"), join(folder, "src"), { recursive: true });
  const url = (path: string) => pathToFileURL(join(folder, "src", path)).href;
  return { gate: await import(url("repair/live-admission.ts")) as typeof Admission, url };
}

test("live admission serializes different repairs and releases only on positive confirmation", async t => {
  const { gate } = await isolated(t);
  let enter!: () => void;
  let unblock!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const release = new Promise<void>(resolve => { unblock = resolve; });
  const first = gate.invokeAdmitted(id("a"), standalone, async ticket => {
    assert.equal(gate.consumeLiveTicket(ticket), true);
    assert.equal(gate.consumeLiveTicket(ticket), false);
    enter();
    await release;
    return confirmed;
  });
  await Promise.race([entered, first.then(() => { throw new Error("First invocation never entered"); })]);
  try {
    assert.deepEqual(await gate.invokeAdmitted(id("b"), standalone, async () => assert.fail("concurrent dispatch")), { ok: false, reason: "unsafe-result" });
  } finally { unblock(); }
  assert.equal((await first).ok, true);
  assert.equal((await gate.invokeAdmitted(id("b"), standalone, async () => confirmed)).ok, true);
  assert.deepEqual(await gate.invokeAdmitted(id("b"), standalone, async () => ({ ok: false, reason: "timeout" })),
    { ok: false, reason: "termination-unconfirmed" });
  assert.equal((await gate.invokeAdmitted(id("a"), standalone, async () => assert.fail("dispatch after timeout"))).ok, false);
});

test("crash after durable admission blocks dispatch in a new process", async t => {
  const { gate, url } = await isolated(t);
  const args = ["--import", "tsx", "tests/repair/live-restart.fixture.ts", url("repair/live-admission.ts")];
  const options = { cwd: REPO_ROOT, env: { ...platformEnvironment(), TSX_DISABLE_CACHE: "1" }, timeoutMs: 60000, maxBytes: 8192 };
  assert.equal((await runNative(process.execPath, [...args, id("c"), "crash"], options)).code, 0);
  assert.equal((await runNative(process.execPath, [...args, id("d"), "check"], options)).code, 0);
  assert.equal((await gate.invokeAdmitted(id("e"), standalone, async () => assert.fail("dispatch after controller crash"))).ok, false);
});

test("watch binding rejects standalone start and resume and enforces the watch budget", async t => {
  const { gate, url } = await isolated(t);
  const campaign = await import(url("campaign/service.ts")) as typeof Campaign;
  const repair = await import(url("repair/service.ts")) as typeof Repair;
  const jobs = await import(url("orchestration/store.ts")) as typeof Jobs;
  const config: Config = { revision: "3".repeat(40), mode: "overnight", label: "live-ownership-test", provider: "live", budget: 1 };
  const start = Date.now();
  const plan = schedule(config, start);
  const task = plan.find(row => row.id === "repair-and-verify")!;
  const liveConfig = task.campaign!;
  const watch = { watchId: watchId(config), campaignId: campaignId(liveConfig), budget: 1, epoch: 1 };
  const partition = partitions(liveConfig)[0];
  const repairJob = repairId(partition.id);
  await gate.bindLiveWatch(watch, [repairJob]);
  let calls = 0;
  const deps: Campaign.Dependencies = { readSource: fakeSource, provider: { mode: "live", invoke: async prompt => {
    calls++;
    return { ok: true, termination: "confirmed", value: mockProposal(parsePrompt(prompt)) };
  } } };
  const standaloneDeps = { live: standalone, readSource: fakeSource, invoke: async () => assert.fail("standalone dispatch") };
  await assert.rejects(campaign.startCampaign(liveConfig, deps), /recorded Night Watch owner/);
  await assert.rejects(campaign.startCampaign(liveConfig, deps, { liveWatch: watch }), /job ID|ledger missing/);
  await assert.rejects(repair.resumeRepair(repairJob, standaloneDeps), /owned by another workflow/);
  const store = await jobs.openJobStore(watch.watchId, true);
  try {
    await store.saveIf(watch.watchId, () => encode(watch.watchId, { config, start, last: task.due, finish: null,
      owner: process.pid, owners: 1, ownershipStarted: start, longestObservedMs: 0, holdLive: false, open: null,
      intervals: [], events: [], quality: null, schedule: plan, tasks: plan.map(row => ({ id: row.id,
        status: row === task ? "running" : "pending", attempts: row === task ? 1 : 0, notBefore: row.due,
        first: row === task ? row.due : null, ended: null, reason: null, receipt: null })) }));
  } finally { store.close(); }
  const first = await campaign.startCampaign(liveConfig, deps, { liveWatch: watch,
    afterChild: async stage => { if (stage === "repair-0") throw new Error("simulated parent checkpoint loss"); } });
  assert.equal(first.status, "failed");
  assert.equal(first.provider.reserved, 1);
  await assert.rejects(campaign.resumeCampaign(watch.campaignId, deps), /recorded Night Watch owner/);
  await assert.rejects(repair.startRepair(partition.id, "auth", standaloneDeps), /owned by another workflow/);
  const resumed = await campaign.resumeCampaign(watch.campaignId, deps, { liveWatch: watch });
  assert.equal(resumed.status, "completed");
  assert.equal(resumed.provider.remaining, 0);
  assert.equal(resumed.provider.reserved, 1);
  assert.equal(calls, 1);
});
