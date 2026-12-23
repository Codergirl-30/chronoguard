import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { campaignId, partitions, type CampaignConfig } from "../../src/campaign/plan.js";
import { inspectCampaign, startCampaign } from "../../src/campaign/service.js";
import { loadDashboard } from "../../src/dashboard/evidence.js";
import { RUNTIME_DIRECTORY } from "../../src/orchestration/store.js";
import { assess, MAX_ANALYSIS_AGE_MS, type Evidence } from "../../src/quality/sonar.js";
import { importEvidence, qualityForRevision } from "../../src/quality/store.js";
import { reviewDecision, runQualityReview } from "../../src/quality/workflow.js";
import { openJobStore } from "../../src/orchestration/store.js";
import { fakeSource } from "../repair/fixtures.js";

// Synthetic SonarQube-shaped fixtures are used only in tests; nothing contacts SonarQube.
const checkedAt = Date.parse("2026-06-14T15:00:00.000Z");
const revision = "a".repeat(40);
const expectation = { revision, organization: "fixture-org", projectKey: "fixture-project" };
const evidence = (overrides: Partial<Evidence> = {}): Evidence => ({
  schemaVersion: 1, ...expectation, analysisId: "synthetic_analysis_01", analyzedAt: "2026-06-13T15:00:00Z", qualityGate: "ERROR",
  metrics: { reliability_rating: 2, security_rating: 1, sqale_rating: 3, coverage: 79.4, duplicated_lines_density: 4.2 },
  referenceUrl: "https://sonarcloud.io/project/activity?id=fixture-project", ...overrides
});

test("projects a valid matching Sonar analysis with manual provenance and preserves a failing gate", () => {
  const value = assess(evidence(), expectation, checkedAt);
  assert.equal(value.status, "available");
  assert.equal(value.provenance, "manual-import");
  assert.equal(value.independentlyAuthenticated, false);
  assert.equal(value.scope, "repository-source");
  assert.equal(value.evidence.qualityGate, "ERROR");
  assert.equal(value.evidence.analyzedAt, "2026-06-13T15:00:00.000Z");
  assert.deepEqual(value.evidence.metrics, evidence().metrics);
  const partial = assess(evidence({ qualityGate: "NONE", metrics: {} }), expectation, checkedAt);
  assert.equal(partial.status, "available");
  assert.deepEqual(partial.evidence.metrics, {});
  assert.equal(assess(evidence({ referenceUrl: 'https://sonarcloud.io/api/qualitygates/project_status?analysisId=synthetic_analysis_01' }), expectation, checkedAt).status, 'available');
});

test("missing, stale, revision mismatch and project mismatch do not expose a gate", () => {
  assert.deepEqual(assess(undefined, expectation, checkedAt), { status: "unavailable", reason: "not-imported" });
  const old = new Date(checkedAt - MAX_ANALYSIS_AGE_MS - 1).toISOString();
  assert.deepEqual(assess(evidence({ analyzedAt: old }), expectation, checkedAt), { status: "stale", reason: "analysis-age" });
  assert.deepEqual(assess(evidence({ revision: "b".repeat(40) }), expectation, checkedAt), { status: "mismatched", reason: "revision" });
  assert.deepEqual(assess(evidence({ organization: "different-org" }), expectation, checkedAt), { status: "mismatched", reason: "project" });
  assert.deepEqual(assess(evidence(), { ...expectation, projectKey: "other-project" }, checkedAt), { status: "mismatched", reason: "project" });
});

test("malformed metadata, unsupported metrics and unsafe references fail closed", () => {
  for (const value of [null, [], { ...evidence(), token: "synthetic secret" }, evidence({ revision: "short" }),
    evidence({ analyzedAt: "2026-04-31T15:00:00Z" }), evidence({ analyzedAt: "2026-06-15T15:00:00Z" }),
    evidence({ qualityGate: "PASS" as Evidence["qualityGate"] }), evidence({ metrics: { coverage: 101 } }),
    evidence({ metrics: { security_rating: 1.5 } }), { ...evidence(), metrics: { unknown: 1 } },
    evidence({ referenceUrl: "https://other.invalid/project/activity?id=fixture-project" }),
    evidence({ referenceUrl: "https://sonarcloud.io/dashboard?id=fixture-project&token=synthetic" }),
    evidence({ referenceUrl: "https://user:password@sonarcloud.io/dashboard?id=fixture-project" }),
    evidence({ referenceUrl: "https://sonarcloud.io/api/qualitygates/project_status?analysisId=wrong-analysis" }),
    evidence({ referenceUrl: "https://sonarcloud.io/dashboard?id=different" })]) {
    assert.deepEqual(assess(value, expectation, checkedAt), { status: "malformed", reason: "invalid-evidence" });
  }
});

test("local imports revalidate persisted evidence and keep previous evidence on rejected import", async t => {
  await mkdir(RUNTIME_DIRECTORY, { recursive: true });
  const root = await mkdtemp(join(RUNTIME_DIRECTORY, "quality-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, "evidence.json");
  assert.equal((await importEvidence(source, expectation, root)).status, "unavailable");
  const value = evidence({ analyzedAt: new Date(Date.now() - 60_000).toISOString() });
  await writeFile(source, JSON.stringify(value));
  const imported = await importEvidence(source, expectation, root);
  assert.equal(imported.status, "available");
  assert.deepEqual(await qualityForRevision(revision, root), imported);
  assert.equal((await qualityForRevision("c".repeat(40), root)).status, "unavailable");
  await writeFile(source, JSON.stringify({ ...value, revision: "c".repeat(40) }));
  assert.equal((await importEvidence(source, expectation, root)).status, "mismatched");
  assert.deepEqual(await qualityForRevision(revision, root), imported);
  await writeFile(join(root, `sonar-${revision}.json`), "malformed JSON");
  assert.equal((await qualityForRevision(revision, root)).status, "malformed");
});

test("release review requires a passing analysis-specific gate bound to the requested project and revision", () => {
  const referenceUrl = "https://sonarcloud.io/api/qualitygates/project_status?analysisId=synthetic_analysis_01";
  for (const qualityGate of ["OK", "ERROR", "WARN", "NONE"] as const) {
    const result = reviewDecision(expectation, assess(evidence({ qualityGate, referenceUrl }), expectation, checkedAt));
    assert.equal(result.action, qualityGate === "OK" ? "queue-human-release-review" : "hold-release-review");
    assert.equal(result.releaseAuthorized, false);
  }
  assert.equal(reviewDecision(expectation, assess(evidence({ qualityGate: "OK" }), expectation, checkedAt)).reason, "analysis-reference-required");
  const passing = assess(evidence({ qualityGate: "OK", referenceUrl }), expectation, checkedAt);
  assert.equal(reviewDecision({ ...expectation, projectKey: "other" }, passing).reason, "evidence-binding");
  assert.equal(reviewDecision({ ...expectation, revision: "b".repeat(40) }, passing).action, "hold-release-review");
});

test("Omega records a hold without evidence and queues one durable handoff once the gate passes", async t => {
  const expected = { ...expectation, revision: randomBytes(20).toString("hex") };
  await mkdir(RUNTIME_DIRECTORY, { recursive: true });
  const root = await mkdtemp(join(RUNTIME_DIRECTORY, "quality-review-test-"));
  const ids = new Set<string>();
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
    await rm(join(RUNTIME_DIRECTORY, `sonar-${expected.revision}.json`), { force: true });
    for (const id of ids) for (const suffix of ["", "-wal", "-shm", "-journal"]) {
      await rm(join(RUNTIME_DIRECTORY, `${id}.sqlite${suffix}`), { force: true });
    }
  });
  const hold = await runQualityReview(expected);
  ids.add(hold.id);
  assert.equal(hold.action, "hold-release-review");
  const source = join(root, "evidence.json");
  await writeFile(source, JSON.stringify(evidence({ ...expected, analyzedAt: new Date(Date.now() - 1000).toISOString(), qualityGate: "OK",
    referenceUrl: "https://sonarcloud.io/api/qualitygates/project_status?analysisId=synthetic_analysis_01" })));
  assert.equal((await importEvidence(source, expected)).status, "available");
  const handoff = await runQualityReview(expected);
  ids.add(handoff.id);
  assert.equal(handoff.action, "queue-human-release-review");
  assert.notEqual(handoff.id, hold.id);
  assert.deepEqual(await runQualityReview(expected), handoff);
  const store = await openJobStore(handoff.id, false);
  try {
    const record = await store.get(handoff.id);
    assert.equal(record?.traceId, handoff.traceId);
    assert.equal(record?.run.status, "succeeded");
    assert.ok(record?.run.steps.some(step => step.nodeId === "triage"));
  } finally { store.close(); }
});

test("campaign and Morning Dossier project the same revision-bound evidence independently of candidate verification", async t => {
  const sourceRevision = randomBytes(20).toString("hex");
  const config: CampaignConfig = { revision: sourceRevision, mode: "offline", requestBudget: 0, firstYear: 2028, years: 1, seed: 42, limit: 36 };
  const detection = partitions(config)[0].id;
  await mkdir(RUNTIME_DIRECTORY, { recursive: true });
  const root = await mkdtemp(join(RUNTIME_DIRECTORY, "quality-report-"));
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
    await rm(join(RUNTIME_DIRECTORY, `sonar-${sourceRevision}.json`), { force: true });
    for (const id of [detection, campaignId(config)]) for (const suffix of ["", "-wal", "-shm", "-journal"]) {
      await rm(join(RUNTIME_DIRECTORY, `${id}.sqlite${suffix}`), { force: true });
    }
  });
  const initial = await startCampaign(config, { readSource: fakeSource });
  assert.equal(initial.status, "completed");
  assert.equal(initial.qualityEvidence.sonarQube.status, "unavailable");
  assert.equal((await loadDashboard({ detection })).qualityEvidence.sonarQube.status, "unavailable");
  const source = join(root, "evidence.json");
  await writeFile(source, JSON.stringify(evidence({ revision: sourceRevision, analyzedAt: new Date(Date.now() - 60_000).toISOString() })));
  const result = await importEvidence(source, { ...expectation, revision: sourceRevision });
  assert.equal(result.status, "available");
  const campaign = await inspectCampaign(campaignId(config));
  const dossier = await loadDashboard({ detection });
  assert.deepEqual(campaign.qualityEvidence.sonarQube, result);
  assert.deepEqual(dossier.qualityEvidence.sonarQube, result);
  assert.equal(campaign.verification, null);
  assert.equal(dossier.verification, null);
});
