import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { ModelProvider } from "@future-agi/omega-core";
import { fingerprint } from "../../src/orchestration/job.js";
import { RUNTIME_DIRECTORY } from "../../src/orchestration/store.js";
import { platformEnvironment, REPO_ROOT, runNative } from "../../src/repair/native.js";
import { consult, LIVE_MODEL, liveProvider, turnDiagnostic } from "../../src/mission/agents.js";
import { approvedDiagnosticRevision, HISTORICAL_PILOT_REVISION, RATE_LIMITED_PILOT_REVISION } from "../../src/mission/pilot-admission.js";
import { LOCAL_MODEL, SMALL_LOCAL_MODEL, ollamaProvider } from "../../src/mission/ollama.js";
import { verifyRule } from "../../src/mission/billing.js";
import { inspectMission, missionKey, runMission, type Mission } from "../../src/mission/service.js";
import { dashboardServer } from "../../src/dashboard/server.js";
import { snapshot } from "../../src/dashboard/snapshot.js";

function fresh(t: TestContext, mode: Mission["mode"] = "fixture"): Mission {
  const mission = { revision: createHash("sha1").update(crypto.randomUUID()).digest("hex"), mode } as const;
  const id = fingerprint("chronoguard-calendar-mission-v1", mission);
  t.after(async () => {
    for (const suffix of ["", "-wal", "-shm", "-journal"]) await rm(join(RUNTIME_DIRECTORY, `${id}.sqlite${suffix}`), { force: true });
  });
  return mission;
}
const provider = (generate: ModelProvider["generate"]): ModelProvider => ({ id: "test-only", supports: ["text"], generate });

test("Omega role decisions adapt the follow-up and resume without replaying a committed investigator", async t => {
  const mission = fresh(t);
  const calls: string[] = [];
  const make = () => provider(async request => {
    assert.equal(request.tools?.length ?? 0, 0);
    assert.equal(request.maxOutputTokens, 192);
    const received = JSON.stringify(request.messages);
    const review = received.includes("followUp");
    calls.push(review ? "reviewer" : "investigator");
    if (review) assert.match(received, /2100-02-28/);
    return { content: review ? '{"cause":"month-overflow","rule":"clamp-target-month"}' : '{"probe":"non-leap-century"}' };
  });
  const checkpoint = await runMission(mission, make, true);
  assert.equal(checkpoint.status, "at-handoff");
  assert.equal(checkpoint.reservations, 1);
  assert.deepEqual(await inspectMission(mission, snapshot), checkpoint);
  const report = await runMission(mission, make);
  assert.equal(report.id, checkpoint.id);
  assert.deepEqual(report.followUp, checkpoint.followUp);
  assert.deepEqual(calls, ["investigator", "reviewer"]);
  assert.equal(report.investigator.runId, checkpoint.investigator.runId);
  assert.notEqual(report.reviewer?.runId, report.investigator.runId);
  assert.match(report.reviewer!.inputFingerprint, /^[a-f0-9]{64}$/);
  assert.equal(report.correction?.verdict, "verified");
  assert.ok(report.correction!.heldOut >= 590);
  assert.ok(report.correction!.reproduced > 0);
  assert.ok(report.correction!.controls > 0);
  assert.equal(report.applied, false);
  assert.equal((await runMission(mission, () => assert.fail("completed turn replayed"))).reservations, 2);
  const raw = await snapshot(report.id);
  await assert.rejects(inspectMission(mission, async () => ({ ...raw, metadata: { ...raw.metadata, checksum: "broken" } })), /inconsistent/);

  const server = dashboardServer(0, mission);
  server.listen(0, "127.0.0.1");
  t.after(() => { server.close(); });
  await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  assert.match(await (await fetch(url)).text(), /Calendar Investigation/);
  const script = await (await fetch(`${url}/app.js`)).text();
  assert.match(script, /Independent oracle/);
  assert.doesNotMatch(script, /\.innerHTML\b|insertAdjacentHTML/);
  const json = await fetch(`${url}/api/report.json`);
  assert.equal(json.status, 200);
  assert.deepEqual(await json.json(), report);
  assert.equal((await fetch(`${url}/api/report.json?mode=live`)).status, 404);
  assert.equal((await fetch(`${url}/api/report.json`, { method: "POST" })).status, 405);
});

test("alternate probes change the evidence and independently reject plausible but wrong rules", async t => {
  const report = await runMission(fresh(t), () => provider(async request => ({ content: JSON.stringify(request.messages).includes("followUp") ?
    '{"cause":"month-overflow","rule":"always-day-28"}' : '{"probe":"leap-february"}' })));
  assert.ok(report.followUp.some(row => row.expected.startsWith("2028-02-29")));
  assert.equal(report.correction?.verdict, "rejected");
  assert.ok(report.correction?.firstFailure);
  assert.equal(verifyRule("roll-over", "year-rollover").verdict, "rejected");
});

test("malformed model decisions leave an unreplayable charged reservation", async t => {
  const mission = fresh(t);
  await assert.rejects(runMission(mission, () => provider(async () => ({ content: '{"probe":"year-rollover","command":"untrusted"}' }))), /reservation remains charged/);
  await assert.rejects(runMission(mission, () => assert.fail("charged turn replayed")), /refusing replay/);
});

test("concurrent attempts cannot consume the same reserved role", async t => {
  const mission = fresh(t);
  let entered!: () => void;
  let release!: () => void;
  const ready = new Promise<void>(resolve => { entered = resolve; });
  const wait = new Promise<void>(resolve => { release = resolve; });
  const first = runMission(mission, () => provider(async () => {
    entered();
    await wait;
    return { content: '{"probe":"year-rollover"}' };
  }), true);
  await Promise.race([ready, first.then(() => assert.fail("first role did not start"))]);
  try {
    await assert.rejects(runMission(mission, () => assert.fail("second provider opened")), /refusing replay/);
  } finally { release(); }
  assert.equal((await first).reservations, 1);
});

test("process loss after reviewer reservation preserves the handoff and blocks replay", async t => {
  const mission = fresh(t);
  const launch = (action: string) => runNative(process.execPath,
    ["--import", "tsx", "tests/mission/process-loss.fixture.ts", mission.revision, action],
    { cwd: REPO_ROOT, env: { ...platformEnvironment(), TSX_DISABLE_CACHE: "1" }, timeoutMs: 60_000, maxBytes: 8192 });
  assert.equal((await launch("handoff")).code, 0);
  assert.equal((await launch("lose-reviewer")).code, 29);
  await assert.rejects(runMission(mission, () => assert.fail("lost turn replayed")), /refusing replay/);
  const held = await inspectMission(mission, snapshot);
  assert.equal(held.status, "held");
  assert.equal(held.reserved, "reviewer");
  assert.equal(held.reservations, 2);
  assert.ok(held.investigator);
  assert.equal(held.reviewer, null);
  assert.equal(held.correction, null);
});

test("diagnostic admission requires a separate exact full revision and refuses the historical hold", () => {
  const candidate = "a".repeat(40);
  assert.equal(approvedDiagnosticRevision(candidate, candidate), true);
  assert.equal(approvedDiagnosticRevision(candidate, undefined), false);
  assert.equal(approvedDiagnosticRevision(candidate, "b".repeat(40)), false);
  assert.equal(approvedDiagnosticRevision("aaaaaaaa", "aaaaaaaa"), false);
  assert.equal(approvedDiagnosticRevision(HISTORICAL_PILOT_REVISION, HISTORICAL_PILOT_REVISION), false);
  assert.equal(approvedDiagnosticRevision(RATE_LIMITED_PILOT_REVISION, RATE_LIMITED_PILOT_REVISION), false);
});

test("local Ollama mode preserves ledger identities and hands off without touching a hosted provider (mocked)", async t => {
  const mission = fresh(t, "local");
  for (const revision of [mission.revision, HISTORICAL_PILOT_REVISION, RATE_LIMITED_PILOT_REVISION]) {
    assert.notEqual(missionKey({ revision, mode: "live" }), missionKey({ revision, mode: "local" }));
  }
  const calls: string[] = [];
  const make = () => ollamaProvider(async body => {
    const request = JSON.parse(body);
    assert.equal(request.model, LOCAL_MODEL);
    assert.equal(request.stream, false);
    assert.equal(request.format, "json");
    assert.equal(request.options.num_predict, 192);
    assert.ok(!("tools" in request));
    const review = body.includes("2100-02-28");
    calls.push(review ? "reviewer" : "investigator");
    const content = review ? '{"cause":"month-overflow","rule":"clamp-target-month"}' : '{"probe":"non-leap-century"}';
    return Buffer.from(JSON.stringify({ model: LOCAL_MODEL, done: true, done_reason: "stop", eval_count: 12, message: { role: "assistant", content } }));
  });
  const handoff = await runMission(mission, make, true);
  const result = await runMission(mission, make);
  assert.equal(result.mode, "local");
  assert.deepEqual(calls, ["investigator", "reviewer"]);
  assert.equal(result.investigator.runId, handoff.investigator.runId);
  assert.equal(result.correction?.verdict, "verified");
});

test("local 3B uses its own ledger and bounded model settings (mocked)", async t => {
  const mission = fresh(t, "local-3b");
  for (const mode of ["local", "live", "fixture"] as const) {
    assert.notEqual(missionKey(mission), missionKey({ ...mission, mode }));
  }
  const handoff = await runMission(mission, () => ollamaProvider(async body => {
    const request = JSON.parse(body);
    assert.equal(request.model, SMALL_LOCAL_MODEL);
    assert.equal(request.options.num_thread, 4);
    assert.equal(request.options.num_predict, 192);
    return Buffer.from(JSON.stringify({ model: SMALL_LOCAL_MODEL, done: true, done_reason: "stop", eval_count: 8,
      message: { role: "assistant", content: '{"probe":"non-leap-century"}' } }));
  }, SMALL_LOCAL_MODEL), true);
  assert.equal(handoff.mode, "local-3b");
  assert.equal(handoff.status, "at-handoff");
  assert.equal((await inspectMission(mission, snapshot)).id, handoff.id);
});

test("invalid local Ollama responses hold the turn without falling back or replaying", async t => {
  const message = { role: "assistant", content: '{"probe":"year-rollover"}' };
  for (const override of [{ done_reason: "length" }, { eval_count: 193 }, { eval_count: undefined },
    { model: "unexpected-model" }, { message: { ...message, tool_calls: [{}] } }]) {
    const mission = fresh(t, "local");
    let calls = 0;
    const provider = () => ollamaProvider(async () => {
      calls++;
      return Buffer.from(JSON.stringify({ model: LOCAL_MODEL, done: true, done_reason: "stop", eval_count: 10, message, ...override }));
    });
    await assert.rejects(runMission(mission, provider), /local response was invalid.*local-only turn remains held/);
    await assert.rejects(runMission(mission, provider), /prior investigator.*local-only.*refusing replay/i);
    assert.equal(calls, 1);
  }
});

test("provider failure reports a sanitized category and leaves the charged turn held", async t => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    return new Response('do not print provider diagnostics', { status: 403 });
  });
  const mission = fresh(t);
  await assert.rejects(runMission(mission, () => liveProvider("fixture-not-a-key")), {
    message: "investigator did not commit (HTTP 403: permission or access policy rejected); its reservation remains charged. No automatic retry."
  });
  await assert.rejects(runMission(mission, () => assert.fail("charged HTTP turn replayed")), /investigator.*1 charged.*refusing replay/);
  assert.equal(calls, 1);
});

test("provider diagnostics distinguish stages without echoing untrusted text (HTTP mocked)", async t => {
  const marker = "private untrusted text";
  const cases: [() => Response, string][] = [
    [() => new Response(marker, { status: 401 }), "HTTP 401: authentication rejected"],
    [() => new Response(marker, { status: 402 }), "HTTP 402: billing or quota rejected"],
    [() => Response.json({ error: { code: "insufficient_quota", message: marker } }, { status: 429 }), "HTTP 429: billing or quota rejected"],
    [() => Response.json({ error: { code: "rate_limit_exceeded" } }, { status: 429 }), "HTTP 429: rate limit reached"],
    [() => new Response(marker, { status: 429 }), "HTTP 429: rate or quota limit; provider reason not confirmed"],
    [() => new Response(marker, { status: 404 }), "HTTP 404: model or endpoint unavailable; check model access"],
    [() => new Response(marker, { status: 503 }), "HTTP 503: provider or gateway failure"],
    [() => new Response(marker), "HTTP 200: provider response was not valid UTF-8 JSON"],
    [() => new Response(Uint8Array.of(0xc3, 0x28)), "HTTP 200: provider response was not valid UTF-8 JSON"],
    [() => new Response("a".repeat(32769)), "HTTP 200: response body missing, unreadable, or oversized"],
    [() => Response.json({ error: { message: marker } }), "HTTP 200: provider or SDK returned an invalid completion envelope"],
    [() => Response.json({ choices: [{ message: { content: marker }, finish_reason: "stop" }] }), "decision parsing: model content was not valid JSON"],
    [() => { throw new TypeError(marker, { cause: { code: "ENOTFOUND" } }); }, "transport: DNS lookup failed"],
    [() => { throw new TypeError(marker, { cause: { code: "CERT_HAS_EXPIRED" } }); }, "transport: TLS certificate validation failed"],
    [() => { throw new TypeError(marker, { cause: { code: "UND_ERR_CONNECT_TIMEOUT" } }); }, "transport: timed out or cancelled"],
    [() => { throw new Error(marker); }, "transport: no HTTP response (connection, TLS, or redirect rejection)"],
  ];
  let testResponse = cases[0][0];
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => { calls++; return testResponse(); });
  for (const [reply, diagnostic] of cases) {
    testResponse = reply;
    const adapter = liveProvider("fixture-not-a-key");
    await assert.rejects(consult("investigator", { sample: 1 }, adapter, "fixture"));
    assert.equal(turnDiagnostic(adapter), diagnostic);
  }
  assert.equal(calls, cases.length);
});

test("live SDK payload is constrained before dispatch (HTTP mocked, no network)", async t => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    calls++;
    assert.equal(url, "https://api.openai.com/v1/chat/completions");
    assert.equal(init.redirect, "error");
    const payload = JSON.parse(String(init.body));
    assert.equal(payload.model, LIVE_MODEL);
    assert.equal(payload.max_tokens, 192);
    assert.ok(!payload.tools?.length);
    return Response.json({ id: "mock", model: LIVE_MODEL, choices: [{ message: { content: '{"probe":"year-rollover"}' }, finish_reason: "stop" }] });
  });
  const adapter = liveProvider("fixture-not-a-key");
  assert.deepEqual((await consult("investigator", { sample: 1 }, adapter, "fixture")).decision, { probe: "year-rollover" });
  await assert.rejects(consult("investigator", { sample: 2 }, adapter, "fixture-again"));
  assert.equal(calls, 1);
});

test("the investigator doubles as the provider probe before the reviewer; only two requests (HTTP mocked)", async t => {
  const calls: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const body = String(init.body);
    assert.ok(Buffer.byteLength(body) <= 8192);
    const review = body.includes("2100-02-28");
    calls.push(review ? "reviewer" : "investigator");
    assert.equal(JSON.parse(body).max_tokens, 192);
    const content = review ? '{"cause":"month-overflow","rule":"clamp-target-month"}' : '{"probe":"non-leap-century"}';
    return Response.json({ id: "mock", model: LIVE_MODEL, choices: [{ message: { content }, finish_reason: "stop" }] });
  });
  const result = await runMission(fresh(t), () => liveProvider("fixture-not-a-key"));
  assert.deepEqual(calls, ["investigator", "reviewer"]);
  assert.equal(result.reservations, 2);
  assert.equal(result.correction?.verdict, "verified");
});
