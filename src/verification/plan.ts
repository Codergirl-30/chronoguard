import { join } from "node:path";
import { fingerprint, MAX_JOB_SCENARIOS, reportReference, sweepOptions } from "../orchestration/job.js";
import { openJobStore, TIMEZONE_VERSION, unpackRecord } from "../orchestration/store.js";
import { generateScenarios } from "../temporal/generator.js";
import { REPO_ROOT } from "../repair/native.js";
import { inspectRepair } from "../repair/service.js";
import { readRegular, sha256, TARGET, validRevision } from "../repair/source.js";
import { hexId } from "../repair/store.js";
import { CONTRACTS, identifyScenario } from "../temporal/evidence.js";
import { evaluateOracle } from "../temporal/oracle.js";
import { DAY_MS, iso, parseInstant, type Scenario } from "../temporal/scenario.js";
import { admitAuth, AdmissionError, evaluateAuth, POLICY } from "./auth-interpreter.js";

export type AuthCase = Extract<Scenario, { category: "auth" }>;
export const LEGACY_STAGES = ["controls", "replay", "sweep-0", "sweep-1", "sweep-2"] as const;
const BATCH_SIZE = 32;
export type Stage = string;
export interface Material {
  identity: { repairId: string; proposalId: string; originalHash: string; candidateHash: string; revision: string; detectionId: string; detectionHash: string };
  original: string;
  candidate: string;
  replay: readonly AuthCase[];
  detection: readonly AuthCase[];
}
export async function readMaterial(repairId: string): Promise<Material> {
  if (!hexId.test(repairId)) throw new Error("Invalid repair ID.");
  const repair = await inspectRepair(repairId);
  const attempt = repair.categories.find(item => item.category === "auth")?.attempts.find(item => item.status === "pending-verification");
  if (repair.status !== "completed" || !attempt || !repair.sourceRevision || !repair.detectionEvidenceSha256) throw new Error("Completed authentication proposal required.");
  const { proposal } = attempt;
  const store = await openJobStore(repair.detectionId, false);
  let detection;
  try {
    const record = await store.get(repair.detectionId);
    if (!record) throw new Error("Detection evidence missing.");
    detection = unpackRecord(repair.detectionId, record).state;
  } finally { store.close(); }
  if (detection.status !== "completed" || !detection.report || detection.timezoneVersion !== TIMEZONE_VERSION ||
      reportReference(repair.detectionId, detection.report).evidenceFingerprint !== repair.detectionEvidenceSha256 ||
      detection.spec.sourceRevision !== repair.sourceRevision) throw new Error("Detection evidence binding mismatch.");
  const generated = generateScenarios(sweepOptions(detection.spec));
  const ids = generated.map(item => item.id);
  const committedIds = detection.batches.flatMap(item => item.scenarioIds);
  if (ids.length !== committedIds.length || ids.some((id, i) => id !== committedIds[i]) ||
      fingerprint("scenario-plan", ids) !== detection.plan?.fingerprint) throw new Error("Detection scenario plan no longer reproduces.");
  const originalBytes = await readRegular(join(REPO_ROOT, TARGET.auth), 8192, "100644");
  if (sha256(originalBytes) !== proposal.originalSourceSha256) throw new Error("Original authentication source hash mismatch.");
  const replay = detection.report?.failureGroups.filter(group => group.category === "auth" && group.rule === CONTRACTS.auth)
    .flatMap(group => group.reproductions.flatMap(item => item.status === "mismatch" && item.scenario.category === "auth" ? [item.scenario] : [])) ?? [];
  if (!replay.length) throw new Error("Authentication mismatch evidence required.");
  return { identity: { repairId, proposalId: proposal.proposalId, originalHash: proposal.originalSourceSha256,
    candidateHash: sha256(proposal.replacementSource), revision: repair.sourceRevision, detectionId: repair.detectionId,
    detectionHash: repair.detectionEvidenceSha256 }, original: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(originalBytes),
    candidate: proposal.replacementSource, replay, detection: generated.filter(item => item.category === "auth") };
}

export function planFor(material: Material) {
  const { identity } = material;
  if (![identity.repairId, identity.proposalId, identity.originalHash, identity.candidateHash, identity.detectionId, identity.detectionHash].every(id => hexId.test(id)) ||
      !validRevision(identity.revision) || sha256(material.original) !== identity.originalHash || sha256(material.candidate) !== identity.candidateHash ||
      material.replay.length < 1 || material.replay.length > MAX_JOB_SCENARIOS ||
      material.detection.length < 1 || material.detection.length > MAX_JOB_SCENARIOS) throw new Error("Invalid verification material.");
  const validate = (cases: readonly AuthCase[]) => {
    const seen = new Set<string>();
    for (const item of cases) {
      if (item.category !== "auth" || item.timeZone !== "UTC" || !Number.isInteger(item.seed) || item.seed < 0 || item.seed > 0xffff_ffff ||
          typeof item.simulatedAt !== "string" || parseInstant(item.simulatedAt) === undefined ||
          typeof item.input?.expiresAt !== "string" || parseInstant(item.input.expiresAt) === undefined || seen.has(item.id) ||
          identifyScenario(item.seed, { category: "auth", timeZone: "UTC", simulatedAt: item.simulatedAt, input: { expiresAt: item.input.expiresAt } }).id !== item.id) {
        throw new Error("Malformed or duplicate authentication scenario evidence.");
      }
      seen.add(item.id);
    }
    return seen;
  };
  const detectorIds = validate(material.detection);
  validate(material.replay);
  if (material.replay.some(item => !detectorIds.has(item.id) || item.simulatedAt !== item.input.expiresAt)) throw new Error("Replay evidence is not a detection expiry boundary.");
  const seed = 42;
  const caseAt = (expiry: number, delta: number): AuthCase => {
    const item = identifyScenario(seed, { category: "auth", timeZone: "UTC", simulatedAt: iso(expiry + delta), input: { expiresAt: iso(expiry) } });
    if (item.category !== "auth") throw new Error("Invalid generated case.");
    return item;
  };
  const controls = [-1, 0, 1].map(delta => caseAt(Date.UTC(2025, 5, 1, 12), delta));
  const sweep = Array.from({ length: 32 }, (_, i) => Date.UTC(2000, 0, 1) + i * 953 * DAY_MS + (i * 104729) % DAY_MS);
  const stages: Record<Stage, readonly AuthCase[]> = { controls };
  for (const [name, cases] of [["replay", material.replay], ["detection", material.detection]] as const) {
    for (let i = 0; i < cases.length; i += BATCH_SIZE) stages[`${name}-${i / BATCH_SIZE}`] = cases.slice(i, i + BATCH_SIZE);
  }
  stages["sweep-0"] = sweep.map(at => caseAt(at, -1));
  stages["sweep-1"] = sweep.map(at => caseAt(at, 0));
  stages["sweep-2"] = sweep.map(at => caseAt(at, 1));
  const planHash = fingerprint("verification-plan", stages);
  const manifest = { ...identity, policy: POLICY, planHash, replayAvailable: material.replay.length,
    batches: Object.entries(stages).map(([stage, cases]) => ({ stage, count: cases.length })) };
  return { id: fingerprint("verification-job", manifest), manifest, stages };
}

export type Plan = ReturnType<typeof planFor>;
export function admission(material: Material): string | null {
  for (const [source, label] of [[material.original, "original"], [material.candidate, "candidate"]] as const) {
    try { admitAuth(source); }
    catch (error) { if (error instanceof AdmissionError) return `${label}:${error.reason}`; throw error; }
  }
  return null;
}

export function batch(material: Material, cases: readonly AuthCase[]) {
  const original = admitAuth(material.original), candidate = admitAuth(material.candidate);
  return cases.map(scenario => {
    const answer = evaluateOracle(scenario);
    const now = parseInstant(scenario.simulatedAt), expiry = parseInstant(scenario.input.expiresAt);
    if (answer.status === "unsupported" || typeof answer.expected !== "boolean" || now === undefined || expiry === undefined) {
      return { scenario, status: "unsupported" as const, reason: answer.status === "unsupported" ? answer.reason : "invalid-auth-case" };
    }
    const baseline = evaluateAuth(original, now, expiry), actual = evaluateAuth(candidate, now, expiry);
    const baselineOk = now === expiry ? baseline !== answer.expected : baseline === answer.expected;
    const reason = !baselineOk ? "baseline-control-mismatch" : actual !== answer.expected ? "candidate-mismatch" : null;
    return { scenario, status: reason ? "failed" as const : "passed" as const, reason, expected: answer.expected, baseline, actual };
  });
}
