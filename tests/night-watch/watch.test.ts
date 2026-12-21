import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { partitions } from "../../src/campaign/plan.js";
import { inspectCampaign, startCampaign } from "../../src/campaign/service.js";
import { loadDashboard } from "../../src/dashboard/evidence.js";
import { allows3bOptions, canStart3b, isolatedEnvironment, mustStop3b } from "../../src/night-watch/ollama-guard.js";
import { calendarId } from "../../src/night-watch/calendar.js";
import { SMALL_LOCAL_MODEL } from "../../src/mission/ollama.js";
import { semanticId } from "../../src/night-watch/campaign.js";
import { OVERNIGHT_MS, schedule, watchId, type Config } from "../../src/night-watch/plan.js";
import { inspectWatch, exportWatch } from "../../src/night-watch/report.js";
import { startWatch, resumeWatch, type Clock } from "../../src/night-watch/service.js";
import { RUNTIME_DIRECTORY } from "../../src/orchestration/store.js";
import { importEvidence } from "../../src/quality/store.js";
import { repairId } from "../../src/repair/store.js";
import { ledgerId, reserve, release } from "../../src/supervisor/ledger.js";
import { identifyScenario } from "../../src/temporal/evidence.js";
import type { ScenarioDraft } from "../../src/temporal/scenario.js";
import { fakeSource, mockProposal, parsePrompt } from "../repair/fixtures.js";

function setup(t: TestContext, options: Partial<Config> = {}) {
  let time = Date.now();
  const clock: Clock = { now: () => time, wait: async ms => { time += ms; } };
  const tick = (ms: number) => { time += ms; };
  const config: Config = { revision: randomBytes(20).toString("hex"), label: "test-night", mode: "rehearsal", provider: "offline", budget: 0, ...options };
  const id = watchId(config), plan = schedule(config, time);
  const ids = new Set([id, ...(config.local3b ? [calendarId(config.revision, id)] : [])]);
  for (const row of plan) if (row.campaignId && row.campaign) {
    ids.add(row.campaignId);
    for (const detection of partitions(row.campaign)) {
      ids.add(detection.id); ids.add(ledgerId({ kind: "detection", id: detection.id }));
      const repair = repairId(detection.id);
      ids.add(repair); ids.add(ledgerId({ kind: "repair", id: repair }));
    }
  }
  t.after(async () => {
    for (const id of ids) for (const suffix of ["", "-wal", "-shm", "-journal"]) await rm(join(RUNTIME_DIRECTORY, `${id}.sqlite${suffix}`), { force: true });
    for (const name of [`night-watch-${id}.jsonl`, `sonar-${config.revision}.json`]) await rm(join(RUNTIME_DIRECTORY, name), { force: true });
  });
  return { config, clock, tick, id, plan, ids };
}

test("overnight plan is 375 minutes with distinct date windows; seed-only changes are not new inputs", () => {
  const plan = schedule({ revision: "a".repeat(40), label: "plan", mode: "overnight", provider: "live", budget: 3 }, 0);
  assert.equal(plan.at(-1)?.due, OVERNIGHT_MS);
  assert.equal(plan.filter(row => row.campaign?.mode === "live").length, 1);
  const campaigns = plan.flatMap(row => row.campaign ? [row.campaign] : []);
  assert.equal(new Set(campaigns.map(row => row.window?.from)).size, 7);
  assert.ok(plan.every((row, i) => row.deadline > row.due && (!i || row.due >= plan[i - 1].deadline)));
  const local = schedule({ revision: "a".repeat(40), label: "plan", mode: "overnight", provider: "offline", budget: 0, local3b: true }, 0);
  assert.equal(local.at(-1)?.due, OVERNIGHT_MS);
  assert.equal(local.find(row => row.id === "calendar-3b")?.due, 80 * 60_000);
  assert.ok(local.every((row, i) => !i || row.due >= local[i - 1].deadline));
  assert.throws(() => watchId({ revision: "a".repeat(40), label: "plan", mode: "overnight", provider: "live", budget: 1, local3b: true }), /offline/);
  const draft: ScenarioDraft = { category: "auth", timeZone: "UTC", simulatedAt: "2027-01-01T00:00:00.000Z", input: { expiresAt: "2027-01-01T00:00:00.000Z" } };
  assert.notEqual(identifyScenario(1, draft).id, identifyScenario(2, draft).id);
  assert.equal(semanticId(identifyScenario(1, draft)), semanticId(identifyScenario(2, draft)));
});

test("rehearsal claims once, reconciles a durably completed campaign, and exports sanitized Dossier evidence", async t => {
  const { config, clock, tick, id, plan } = setup(t);
  let ready!: () => void, continueRun!: () => void;
  const reached = new Promise<void>(resolve => { ready = resolve; });
  const releaseProbe = new Promise<void>(resolve => { continueRun = resolve; });
  const initial = startWatch(config, { readSource: fakeSource }, { clock, afterChild: async task => {
    if (task === "baseline") { ready(); await releaseProbe; throw new Error("C:\\Users\\PRIVATE raw token diagnostic"); }
  } });
  try {
    assert.equal(await Promise.race([reached.then(() => "held"), initial.then(value => value.status)]), "held");
    await assert.rejects(resumeWatch(id, { readSource: fakeSource }, { clock }), /live owner/);
  } finally { continueRun(); }
  const stopped = await initial;
  assert.equal(stopped.status, "interrupted");
  assert.equal((await inspectCampaign(plan[0].campaignId!)).runs, 1);
  tick(100);
  const report = await resumeWatch(id, { readSource: fakeSource }, { clock, afterChild: async () => tick(20) });
  assert.equal(report.status, "completed");
  assert.equal(report.mode, "rehearsal");
  assert.equal(report.qualifyingEnduranceClaim, false);
  assert.equal(report.investigations[0].reason, "reconciled-existing-campaign");
  assert.equal((await inspectCampaign(plan[0].campaignId!)).runs, 1);
  assert.equal(report.durationsMs.active, 140);
  assert.equal(report.durationsMs.unobserved, 100);
  assert.equal(report.elapsedMs, report.durationsMs.active + report.durationsMs.waiting + report.durationsMs.unobserved);
  assert.ok(report.coverage.uniqueScenarios > 0 && report.coverage.uniqueReproductions > 0);
  assert.equal(report.qualityEvidence.sonarQube.status, "unavailable");
  assert.deepEqual(await inspectWatch(id), report);
  const detection = partitions(plan[0].campaign!)[0].id;
  const dossier = await loadDashboard({ detection, watch: id });
  assert.equal(dossier.nightWatch?.watchId, id);
  const directory = await mkdtemp(join(RUNTIME_DIRECTORY, "night-watch-export-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await exportWatch(id, directory);
  const logs = await readFile(join(directory, `night-watch-${id}`, "events.jsonl"), "utf8");
  assert.doesNotMatch(logs, /PRIVATE|raw token|test-night/);
  const events = logs.trim().split("\n").map(line => JSON.parse(line));
  assert.ok(events.some(event => event.event === "interval" && event.kind === "waiting"));
  assert.ok(events.some(event => event.event === "child-reconciled"));
  await assert.rejects(exportWatch(id, directory), /EEXIST/);
});

test("overnight 3B guard keeps memory boundaries and a credential-free loopback daemon environment", () => {
  const GiB = 2 ** 30;
  assert.equal(canStart3b(6 * GiB - 1), false);
  assert.equal(canStart3b(6 * GiB), true);
  assert.equal(canStart3b(NaN), false);
  assert.equal(mustStop3b(2 * GiB - 1), true);
  assert.equal(mustStop3b(2 * GiB), false);
  assert.equal(mustStop3b(NaN), true);
  const env = isolatedEnvironment("isolated-profile", "verified-models");
  assert.equal(env.OLLAMA_NO_CLOUD, "1");
  assert.equal(env.OLLAMA_HOST, "127.0.0.1:11434");
  assert.equal(env.OLLAMA_CONTEXT_LENGTH, "2048");
  assert.equal(env.OLLAMA_NUM_PARALLEL, "1");
  assert.equal(env.OLLAMA_KEEP_ALIVE, "0");
  for (const key of ["PATH", "NODE_OPTIONS", "HTTPS_PROXY", "OLLAMA_API_KEY", "OPENAI_API_KEY", "CHRONOGUARD_PILOT_OPENAI_KEY"]) {
    assert.equal(Object.hasOwn(env, key), false);
  }
});

test("overnight 3B CLI admission rejects rehearsal and mixed provider flags", () => {
  assert.equal(allows3bOptions("start", "rehearsal", false), false);
  assert.equal(allows3bOptions("start", "overnight", true), false);
  assert.equal(allows3bOptions("resume", undefined, true), false);
  assert.equal(allows3bOptions("start", "overnight", false), true);
  assert.equal(allows3bOptions("resume", undefined, false), true);
});

test("3B reconciles both child commit barriers after mocked crashes without replay", async t => {
  const { config, clock, id } = setup(t, { local3b: true });
  const calls: string[] = [];
  const deps = { readSource: fakeSource };
  const calendarGuard = { withTurn: async <T>(action: (transport?: (body: string) => Promise<Buffer>) => Promise<T | null>) => action(async body => {
    const input = JSON.parse(body);
    assert.equal(input.model, SMALL_LOCAL_MODEL);
    assert.equal(input.options.num_thread, 4);
    const review = body.includes("2100-02-28");
    calls.push(review ? "reviewer" : "investigator");
    const content = review ? '{"cause":"month-overflow","rule":"roll-over"}' : '{"probe":"non-leap-century"}';
    return Buffer.from(JSON.stringify({ model: SMALL_LOCAL_MODEL, done: true, done_reason: "stop", eval_count: 12, message: { role: "assistant", content } }));
  }) };
  const afterChild = async (task: string) => { if (task === "calendar-3b") throw new Error("mocked crash at child commit barrier"); };
  assert.equal((await startWatch(config, deps, { clock, calendarGuard, afterChild })).status, "interrupted");
  assert.deepEqual(calls, ["investigator"]);
  assert.equal((await resumeWatch(id, deps, { clock, calendarGuard, afterChild })).status, "interrupted");
  assert.deepEqual(calls, ["investigator", "reviewer"]);
  const report = await resumeWatch(id, deps, { clock });
  assert.equal(report.status, "completed");
  assert.equal(report.calendarMission?.status, "reviewed");
  assert.equal(report.calendarMission?.reservations, 2);
  assert.equal(report.calendarMission?.correction?.verdict, "rejected");
  assert.equal(report.calendarMission?.correction?.failures, 62);
  assert.equal(report.calendarMission?.applied, false);
  assert.equal(report.provider.recordedReservations, 0);
  assert.equal(report.qualifyingEnduranceClaim, false);
  assert.deepEqual(await inspectWatch(id), report);
});

test("3B defers without reserving and holds an uncommitted turn without replay", async t => {
  const { config, clock } = setup(t, { local3b: true });
  let admissions = 0;
  let calls = 0;
  const report = await startWatch(config, { readSource: fakeSource }, { clock, calendarGuard: {
    async withTurn(action) {
      if (++admissions === 1) return null;
      return action(async () => { calls++; throw new Error("mocked loss after reservation"); });
    }
  } });
  assert.equal(admissions, 2);
  assert.equal(calls, 1);
  assert.equal(report.status, "completed-with-gaps");
  assert.equal(report.calendarMission?.status, "held");
  assert.equal(report.calendarMission?.reservations, 1);
  assert.equal(report.calendarMission?.reserved, "investigator");
  assert.ok(report.recovery.some(event => event.reason === "calendar-guard-deferred"));
  assert.equal(report.investigations.at(-1)?.id, "morning-dossier");
  assert.equal(report.investigations.at(-1)?.status, "completed");
});

test("single provider campaign preserves its budget and reports failed manual quality evidence separately", async t => {
  const { config, clock, id, ids } = setup(t, { provider: "mock", budget: 1 });
  const calls: string[] = [];
  const deps = { readSource: fakeSource, provider: { mode: "mock" as const, invoke: async (prompt: string) => {
    const data = parsePrompt(prompt);
    calls.push(data.category);
    return { ok: true as const, value: { ...mockProposal(data), replacementSource: data.source.replace(" <= ", " < ") } };
  } } };
  // This is explicitly a test-only Sonar-shaped fixture.
  await mkdir(RUNTIME_DIRECTORY, { recursive: true });
  const path = join(RUNTIME_DIRECTORY, `test-sonar-${id}.json`);
  t.after(() => rm(path, { force: true }));
  const expected = { revision: config.revision, organization: "test-org", projectKey: "test-project" };
  await writeFile(path, JSON.stringify({ ...expected, schemaVersion: 1, analysisId: "test-analysis", analyzedAt: new Date(Date.now()-1000).toISOString(),
    qualityGate: "ERROR", metrics: {}, referenceUrl: "https://sonarcloud.io/dashboard?id=test-project" }));
  assert.equal((await importEvidence(path, expected)).status, "available");
  const paused = await startWatch(config, deps, { clock, afterChild: async task => { if (task === "repair-and-verify") throw new Error("simulated barrier failure"); } });
  assert.equal(paused.status, "interrupted");
  const outcome = await resumeWatch(id, deps, { clock });
  if (outcome.verification) { ids.add(outcome.verification.id); ids.add(ledgerId({ kind: "verification", id: outcome.verification.id })); }
  assert.equal(outcome.status, "completed");
  assert.deepEqual(calls, ["auth"]);
  assert.equal(outcome.provider.recordedReservations, 1);
  assert.equal(outcome.verification?.report.verdict, "passed");
  assert.equal(outcome.qualityEvidence.sonarQube.status, "available");
  assert.equal(outcome.qualityEvidence.sonarQube.evidence.qualityGate, "ERROR");
  assert.ok(outcome.repairs.every(row => row.applied === false));
});

test("restarts an interrupted child automatically and holds provider requests after an unconfirmed timeout", async t => {
  const { config, clock, plan } = setup(t, { provider: "mock", budget: 3 });
  const drain = new AbortController();
  const interrupted = await startCampaign(plan[0].campaign!, { readSource: fakeSource }, {
    signal: drain.signal, afterChild: async () => { drain.abort(); }
  });
  assert.equal(interrupted.status, "interrupted");
  assert.equal(interrupted.completedPartitions[0].attempts, 1);
  let calls = 0;
  const report = await startWatch(config, { readSource: fakeSource, provider: { mode: "mock", invoke: async () => {
    calls++;
    return { ok: false, reason: "timeout" };
  } } }, { clock });
  assert.equal(report.status, "completed");
  assert.equal(report.investigations[0].detection[0].attempts, 1);
  assert.equal(report.investigations[0].childRecovery[0].reason, "interrupted");
  assert.equal(calls, 1);
  assert.equal(report.provider.recordedReservations, 1);
  assert.equal(report.provider.heldAfterUnconfirmedExit, true);
  assert.equal(report.provider.attempts[0].result, "timeout");
});

test("backoff, retry exhaustion and unconfirmed supervisor termination do not permit duplicate launches", async t => {
  const { config, id, clock, plan } = setup(t);
  const detection = partitions(plan[0].campaign!)[0].id;
  const job = { kind: "detection" as const, id: detection };
  const reserved = await reserve(job);
  assert.equal(reserved.kind, "reserved");
  await release(job, reserved.attempts, true);
  const report = await startWatch(config, { readSource: fakeSource }, { clock });
  assert.equal(report.status, "completed-with-gaps");
  assert.equal(report.investigations[0].status, "failed");
  assert.equal(report.investigations[0].attempts, 3);
  assert.equal(report.investigations[0].reason, "retry-budget-exhausted");
  assert.equal(report.investigations[0].detection.length, 0);
  assert.ok(report.intervals.some(row => row.reason === "backoff" && row.durationMs > 0));
  assert.equal(report.investigations.at(-1)?.status, "completed");
  await assert.rejects(resumeWatch(id, { readSource: fakeSource }, { clock }), /finished/);
});
