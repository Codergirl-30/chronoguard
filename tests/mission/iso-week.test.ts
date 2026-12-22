import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { dashboardServer } from "../../src/dashboard/server.js";
import { isoWeekId, type inspectIsoWeek } from "../../src/mission/iso-week-workflow.js";
import { RUNTIME_DIRECTORY } from "../../src/orchestration/store.js";
import { decodeLegacyWeekDate, decodeStrictWeekDate } from "../../src/playground/iso-week.js";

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
async function runWorker(id: string, action: "interrupt" | "resume") {
  const messages: Message[] = [];
  const child = fork(new URL("./iso-week-worker.fixture.ts", import.meta.url), [id, action],
    { execArgv: ["--import", "tsx"], stdio: ["ignore", "ignore", "inherit", "ipc"] });
  let killed = false;
  child.on("message", raw => {
    const message = raw as Message;
    messages.push(message);
    if (action === "interrupt" && message.kind === "stage" && message.receipt.stage === "baseline") killed = child.kill("SIGKILL");
  });
  const timer = setTimeout(() => child.kill("SIGKILL"), 90_000);
  try {
    const [code, signal] = await once(child, "close");
    return { code, signal, killed, messages };
  } finally { clearTimeout(timer); }
}

test("Omega resumes after real worker termination without replay and dashboard reads the evidence", { timeout: 190_000 }, async t => {
  const id = isoWeekId(`recovery-${crypto.randomUUID()}`);
  t.after(async () => {
    for (const suffix of ["", "-wal", "-shm", "-journal"]) await rm(join(RUNTIME_DIRECTORY, `${id}.sqlite${suffix}`), { force: true });
  });
  const interrupted = await runWorker(id, "interrupt");
  assert.equal(interrupted.killed, true);
  assert.equal(interrupted.signal, "SIGKILL");
  const [baseline] = interrupted.messages;
  assert.equal(baseline?.kind, "stage");
  assert.equal(baseline.receipt.stage, "baseline");
  assert.equal(interrupted.messages.length, 1);
  const resumed = await runWorker(id, "resume");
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
  assert.equal(report.baseline.result.mismatches, 2303);
  assert.equal(report.candidate?.result.cases, 148400);
  assert.equal(report.candidate.result.mismatches, 0);
  assert.equal(report.citations.length, 3);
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
