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
  assert.equal((await get("/app.js", "HEAD")).body, "");
  assert.doesNotMatch((await get("/app.js")).body, /\.innerHTML\b|insertAdjacentHTML/);
});
