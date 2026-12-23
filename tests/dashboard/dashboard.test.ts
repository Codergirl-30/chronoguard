import assert from "node:assert/strict";
import { once } from "node:events";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { loadDashboard } from "../../src/dashboard/evidence.js";
import { dashboardServer } from "../../src/dashboard/server.js";
import { snapshot } from "../../src/dashboard/snapshot.js";
import { startJob } from "../../src/orchestration/service.js";
import { startRepair } from "../../src/repair/service.js";
import { startVerification } from "../../src/verification/workflow.js";
import { detectionSpec, fakeSource, mockProposal, parsePrompt, cleanRepair } from "../repair/fixtures.js";

const unknown = "0".repeat(64);
const malicious = '<img src=x onerror="alert(1)">';

test("loads related real checkpoints read-only and projects only report fields", async t => {
  const spec = detectionSpec();
  const run = await startJob(spec);
  t.after(async () => cleanRepair(run.jobId, spec));
  const repair = await startRepair(run.jobId, "auth", { readSource: fakeSource, invoke: async prompt => {
    const source = parsePrompt(prompt);
    return { ok: true, value: { ...mockProposal(source), replacementSource: source.source.replace(" <= ", " < "), rootCause: malicious,
      repairExplanation: "C:\\Users\\personal\\note.ts" } };
  } });
  const checked = await startVerification(repair.repairId);
  const loaded = await loadDashboard({ detection: run.jobId, repair: repair.repairId, verification: checked.verificationId });
  assert.deepEqual(loaded.summary, run.report?.summary);
  assert.equal(loaded.evidence.length, run.report?.summary.failedScenarios);
  assert.equal(loaded.verification?.report?.verdict, "passed");
  assert.equal(loaded.verification?.coverage.overlap, loaded.verification?.coverage.replay);
  assert.ok(loaded.verification?.controls.some(item => item.label === "Exact expiry" && item.original && !item.candidate));
  assert.equal(loaded.repair?.proposals[0].cause, malicious); // display as literal text, never HTML
  assert.match(loaded.repair?.proposals[0].explanation ?? "", /Withheld/);
  assert.ok(!JSON.stringify(loaded).includes("ownerPid") && !JSON.stringify(loaded).includes("personal"));
  const unavailable = await loadDashboard({ detection: run.jobId, repair: unknown, verification: checked.verificationId });
  assert.equal(unavailable.repair, null);
  assert.equal(unavailable.verification, null);
  assert.equal(unavailable.notices.length, 2);
  const raw = await snapshot(run.jobId);
  await assert.rejects(loadDashboard({ detection: run.jobId }, async () => ({ ...raw, metadata: { ...raw.metadata, integrity: "broken" } })));
  await assert.rejects(loadDashboard({ detection: "../outside" }), /Invalid selection/);
});

test("HTTP serves only fixed local routes; malicious data stays JSON", async t => {
  const payload = { notices: [malicious] } as unknown as Awaited<ReturnType<typeof loadDashboard>>;
  const server = dashboardServer(0, { detection: unknown }, async () => payload);
  server.listen(0, "127.0.0.1");
  t.after(() => { server.close(); });
  await once(server, "listening");
  const port = (server.address() as AddressInfo).port;
  const get = (path: string, method = "GET", headers = {}) => new Promise<{ status?: number; headers: Record<string, unknown>; body: string }>((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method, headers }, res => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", text => { body += text; });
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on("error", reject); req.end();
  });
  const html = await get("/");
  assert.equal(html.status, 200);
  assert.match(String(html.headers["content-security-policy"]), /default-src 'none'/);
  assert.doesNotMatch(html.body, /onerror|<script[^>]*>[^<]/);
  const json = await get("/api/report.json");
  assert.deepEqual(JSON.parse(json.body), payload);
  assert.equal(json.headers["content-type"], "application/json; charset=utf-8");
  assert.equal(json.headers["x-content-type-options"], "nosniff");
  assert.equal((await get("/api/report.json", "POST")).status, 405);
  assert.equal((await get("/api/report.json", "GET", { host: "foreign.test" })).status, 403);
  assert.equal((await get("/api/report.json", "GET", { origin: "http://foreign.test" })).status, 403);
  for (const path of ["/api/report.json?job=other", "/%2e%2e/.env", "/.chronoguard-runtime/a.sqlite", "/../README.md"]) assert.equal((await get(path)).status, 404);
  assert.equal((await get("/investigation")).status, 404);
  assert.equal((await get("/api/campaign.json")).status, 404);
  assert.equal((await get("/api/investigation.json")).status, 404);
  assert.equal((await get("/app.js", "HEAD")).body, "");
  assert.doesNotMatch((await get("/app.js")).body, /\.innerHTML\b|insertAdjacentHTML/);
});

test("integrated dossier uses a separate fixed scope and keeps headquarters intact", async t => {
  const server = dashboardServer(0, { detection: unknown }, async () => ({ notices: [] }) as never, { dossier: unknown, campaign: true, agent: { mission: { revision: "0".repeat(40), mode: "local-3b" } } });
  server.listen(0, "127.0.0.1");
  t.after(() => { server.close(); });
  await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  assert.match(await (await fetch(url)).text(), /Bureau Headquarters/);
  assert.match(await (await fetch(`${url}/investigation`)).text(), /href="\/#headquarters"/);
  const headquarters = await fetch(`${url}/api/report.json`);
  assert.equal(headquarters.headers.get("x-chronoguard-dossier"), "available");
  assert.deepEqual(await headquarters.json(), { notices: [] });
  const dossier = await fetch(`${url}/api/investigation.json`);
  assert.equal(dossier.status, 409);
  assert.match(String(dossier.headers.get("content-security-policy")), /connect-src 'self'/);
  assert.equal((await fetch(`${url}/api/investigation.json?id=${unknown}`)).status, 404);
  assert.equal((await fetch(`${url}/api/investigation.json`, { method: "POST" })).status, 405);
  assert.equal(headquarters.headers.get("x-chronoguard-campaign"), "available");
  assert.equal(headquarters.headers.get("x-chronoguard-agent"), "available");
  assert.equal((await fetch(`${url}/agent-results`)).status, 200);
  assert.equal((await fetch(`${url}/api/agent-results.json`)).status, 409);
  assert.equal((await fetch(`${url}/api/agent-results.json?mode=fixture`)).status, 404);
  assert.equal((await fetch(`${url}/api/agent-results.json`, { method: "POST" })).status, 405);
  assert.equal((await fetch(`${url}/campaign`)).status, 200);
  const campaign = await fetch(`${url}/api/campaign.json`);
  assert.equal(campaign.status, 200);
  const index = await campaign.json() as { total: number; verified: number; cases: { key: string; status: string }[] };
  assert.equal(index.total, 30);
  assert.equal(new Set(index.cases.map(row => row.key)).size, 30);
  assert.equal(index.verified, index.cases.filter(row => row.status === "verified").length);
  assert.doesNotMatch(JSON.stringify(index), /[a-f0-9]{64}/);
  assert.equal((await fetch(`${url}/campaign/early-duplicate-daily`)).status, 200);
  const fixture = await (await fetch(`${url}/api/campaign/early-duplicate-daily.json`)).json() as { mode: string };
  assert.equal(fixture.mode, "campaign-fixture");
  for (const path of [`/api/campaign/${unknown}.json`, "/api/campaign/early-duplicate-daily.json?ref=other", "/campaign/not-a-fixture"])
    assert.equal((await fetch(`${url}${path}`)).status, 404);
  for (const path of ["/api/campaign.json", "/api/campaign/early-duplicate-daily.json", "/api/agent-results.json", "/api/investigation.json"]) {
    assert.equal((await fetch(`${url}${path}`, { headers: { origin: "http://foreign.test" } })).status, 403);
    const head = await fetch(`${url}${path}`, { method: "HEAD" });
    assert.notEqual(head.status, 404);
    assert.equal(await head.text(), "");
    assert.equal(head.headers.get("cache-control"), "no-store");
  }
});
