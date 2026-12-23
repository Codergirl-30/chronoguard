import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { dashboardServer } from "../../src/dashboard/server.js";
import { snapshot } from "../../src/dashboard/snapshot.js";
import { isoWeekId, inspectIsoWeek } from "../../src/mission/iso-week-workflow.js";
import { openJobStore, RUNTIME_DIRECTORY } from "../../src/orchestration/store.js";
import { decodeLegacyWeekDate, decodeStrictWeekDate } from "../../src/playground/iso-week.js";
import { checkDaily, checkLordHowe, selectDailyFollowUp, selectTemporalFollowUp } from "../../src/mission/temporal-evidence.js";

test("daily Lord Howe schedules emit once and catch a skipped label", () => {
  const prior = checkLordHowe(false), restored = checkLordHowe(true);
  assert.equal(selectDailyFollowUp(prior, restored), "lord-howe-daily");
  assert.equal(selectDailyFollowUp(prior, prior), null);
  const baseline = checkDaily(false), candidate = checkDaily(true);
  assert.equal(baseline.mismatches, 3);
  assert.equal(baseline.observations[0].actual, "2025-10-04T15:15:00.000Z, 2025-10-04T15:45:00.000Z");
  assert.equal(baseline.observations[1].actual, "2025-10-04T15:00:00.000Z, 2025-10-04T15:30:00.000Z");
  assert.equal(baseline.observations[2].actual, "2025-10-04T15:30:00.000Z, 2025-10-04T16:00:00.000Z");
  assert.equal(candidate.cases, 8);
  assert.equal(candidate.mismatches, 0);
  assert.equal(candidate.oracleFingerprint, baseline.oracleFingerprint);
  assert.deepEqual(candidate.decisions[0], { rule: "match only exact wall-clock labels", verdict: "rejected",
    counterexample: { input: "gap target 02:15", expected: "2025-10-04T15:30:00.000Z", actual: null } });
});

test("Lord Howe keeps valid occurrences after a sub-hour transition", () => {
  assert.equal(selectTemporalFollowUp({}), null);
  const baseline = checkLordHowe(false);
  const candidate = checkLordHowe(true);
  assert.equal(baseline.mismatches, 1);
  assert.equal(baseline.observations[0].actual, "2026-10-03T15:25:00.000Z, 2026-10-03T16:00:00.000Z");
  assert.equal(candidate.mismatches, 0);
  assert.equal(candidate.oracleFingerprint, baseline.oracleFingerprint);
});

test("ISO week parsing reproduces and rejects a nonexistent week", () => {
  const input = "2024-W53-1";
  assert.equal(decodeLegacyWeekDate(input), "2024-12-30");
  assert.throws(() => assert.throws(() => decodeLegacyWeekDate(input), RangeError), { code: "ERR_ASSERTION", operator: "throws" });
  for (const invalid of [input, "2021-W53-1", "2020-W00-1", "2020-W54-1", "2020-W01-0", "2020-W01-8", "2020-W1-1", "2020-W01-1\n", "1969-W01-1", "9999-W01-1"]) {
    assert.throws(() => decodeStrictWeekDate(invalid), RangeError);
  }
  assert.equal(decodeStrictWeekDate("2020-W53-7"), "2021-01-03");
  assert.equal(decodeStrictWeekDate("2025-W01-2"), "2024-12-31");
});

type Report = ReturnType<typeof inspectIsoWeek>;
type Message = { kind: "stage"; receipt: NonNullable<Report["baseline"]> } | { kind: "report"; report: Report };
async function runWorker(id: string, action: "interrupt" | "resume", expanded: boolean, stopAfter: "baseline" | "candidate" = "baseline") {
  const messages: Message[] = [];
  const child = fork(new URL("./iso-week-worker.fixture.ts", import.meta.url), [id, action, expanded ? "expanded" : "iso", stopAfter],
    { execArgv: ["--import", "tsx"], stdio: ["ignore", "ignore", "inherit", "ipc"] });
  let killed = false;
  child.on("message", raw => {
    const message = raw as Message;
    messages.push(message);
    if (action === "interrupt" && message.kind === "stage" && message.receipt.stage === stopAfter) killed = child.kill("SIGKILL");
  });
  const timer = setTimeout(() => child.kill("SIGKILL"), 90_000);
  try {
    const [code, signal] = await once(child, "close");
    return { code, signal, killed, messages };
  } finally { clearTimeout(timer); }
}

test("a committed candidate is pending until Omega finishes", { timeout: 190_000 }, async t => {
  const id = isoWeekId(`recovery-${crypto.randomUUID()}`);
  t.after(async () => {
    for (const suffix of ["", "-wal", "-shm", "-journal"]) await rm(join(RUNTIME_DIRECTORY, `${id}.sqlite${suffix}`), { force: true });
  });
  const interruption = await runWorker(id, "interrupt", false, "candidate");
  assert.equal(interruption.signal, "SIGKILL");
  // A killed SQLite writer may leave a WAL, which the read-only dashboard must refuse.
  // Inspect through the same job store the resume path uses, without changing that dashboard policy.
  const store = await openJobStore(id, false);
  const saved = await (async () => {
    try { return await store.get(id); } finally { store.close(); }
  })();
  assert.ok(saved);
  const draft = inspectIsoWeek(id, saved);
  assert.equal(draft.status, "interrupted");
  assert.equal(draft.candidate?.result.mismatches, 0);
  assert.equal(draft.verdict, "pending");

  const resumed = await runWorker(id, "resume", false);
  assert.equal(resumed.code, 0);
  assert.ok(resumed.messages.every(message => message.kind !== "stage"));
  const completed = inspectIsoWeek(id, await snapshot(id));
  assert.equal(completed.checkpoint?.phase, "finished");
  assert.equal(completed.verdict, "verified");
  assert.deepEqual(completed.candidate, draft.candidate);
});

for (const expanded of [false, true]) test(`${expanded ? "Expanded" : "ISO week"}: Omega resumes after real termination and the dashboard reads the evidence`, { timeout: 190_000 }, async t => {
  const id = isoWeekId(`recovery-${crypto.randomUUID()}`, expanded);
  t.after(async () => {
    for (const suffix of ["", "-wal", "-shm", "-journal"]) await rm(join(RUNTIME_DIRECTORY, `${id}.sqlite${suffix}`), { force: true });
  });
  const interrupted = await runWorker(id, "interrupt", expanded);
  assert.equal(interrupted.killed, true);
  assert.equal(interrupted.signal, "SIGKILL");
  const [baseline] = interrupted.messages;
  assert.equal(baseline?.kind, "stage");
  assert.equal(baseline.receipt.stage, "baseline");
  assert.equal(interrupted.messages.length, 1);
  const resumed = await runWorker(id, "resume", expanded);
  assert.equal(resumed.code, 0);
  assert.deepEqual(resumed.messages.flatMap(message => message.kind === "stage" ? [message.receipt.stage] : []), ["candidate"]);
  const result = resumed.messages.find(message => message.kind === "report");
  assert.ok(result);
  const { report } = result;
  assert.equal(report.id, id);
  assert.equal(report.runs, 2);
  assert.equal(report.status, "completed");
  assert.equal(report.verdict, "verified");
  assert.equal(report.resumedFrom, baseline.receipt.checkpoint);
  assert.deepEqual(report.baseline, baseline.receipt);
  assert.ok(report.candidate);
  const { result: verification } = report.candidate;
  if (expanded) {
    assert.ok(report.baseline.result.mismatches > 2303);
    assert.equal(verification.cases, 148425);
    assert.ok("decisions" in verification);
    assert.equal(selectTemporalFollowUp(verification), "lord-howe");
    assert.deepEqual(verification.decisions[1], { rule: "reuse expiry start offset", verdict: "rejected",
      counterexample: { input: "New York spring grant", expected: "2026-03-14T04:00:00.000Z", actual: "2026-03-14T05:00:00.000Z" } });
    assert.equal(verification.observations.find(row => row.input === "2025-01-31T00:00:00.000Z + 2 monthly periods")?.actual, "2025-03-31T00:00:00.000Z");
    assert.equal(verification.observations.find(row => row.input === "Kolkata monthly grant")?.actual, "2026-03-31T18:30:00.000Z");
    assert.equal(verification.observations.find(row => row.input === "New York spring grant: 0ms from correct cutoff")?.actual, "expired");
    assert.equal(report.citations.length, 6);
  } else {
    assert.equal(report.baseline.result.mismatches, 2303);
    assert.equal(verification.cases, 148400);
    assert.equal(report.citations.length, 3);
  }
  assert.equal(verification.mismatches, 0);
  const server = dashboardServer(0, { isoWeek: id });
  server.listen(0, "127.0.0.1");
  t.after(() => { server.close(); });
  await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const response = await fetch(`${url}/api/report.json`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), report);
  assert.match(await (await fetch(`${url}/app.js`)).text(), /Independent|independent candidate verification/);
  assert.equal((await fetch(`${url}/api/report.json`, { method: "POST" })).status, 405);
  t.diagnostic(JSON.stringify({ id, termination: interrupted.signal, resumedFrom: report.resumedFrom, checkpoint: report.checkpoint?.id,
    traceId: report.traceId, replayedBaseline: false, baselineMismatches: report.baseline.result.mismatches,
    candidateMismatches: report.candidate.result.mismatches, oracle: report.candidate.result.oracleFingerprint }));
});
