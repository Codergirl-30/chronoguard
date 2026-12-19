import { validRevision } from "../repair/source.js";

export const MAX_ANALYSIS_AGE_MS = 90 * 86_400_000;
export const SONAR_METRICS = {
  reliability_rating: "Reliability rating",
  security_rating: "Security rating",
  sqale_rating: "Maintainability rating",
  software_quality_reliability_rating: "Reliability rating (multi-quality)",
  software_quality_security_rating: "Security rating (multi-quality)",
  software_quality_maintainability_rating: "Maintainability rating (multi-quality)",
  coverage: "Coverage",
  duplicated_lines_density: "Duplicated lines"
} as const;
export type Metric = keyof typeof SONAR_METRICS;
type Gate = "OK" | "ERROR" | "WARN" | "NONE";
export interface Evidence {
  schemaVersion: 1;
  organization: string;
  projectKey: string;
  revision: string;
  analysisId: string;
  analyzedAt: string;
  qualityGate: Gate;
  metrics: Partial<Record<Metric, number>>;
  referenceUrl: string;
}
export interface Expected { revision: string; organization: string; projectKey: string }
export type Assessment = { status: "available"; provenance: "manual-import"; independentlyAuthenticated: false; scope: "repository-source"; evidence: Evidence }
  | { status: "unavailable" | "malformed" | "mismatched" | "stale"; reason: "not-imported" | "invalid-evidence" | "revision" | "project" | "analysis-age" };

export const publicIdentity = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value);
const analysisKey = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_-]{8,80}$/.test(value);
export function instant(value: unknown): string {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)) throw new Error("Invalid timestamp.");
  const parsed = new Date(value);
  const canonical = value.includes(".") ? value : value.replace("Z", ".000Z");
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString() !== canonical) throw new Error("Invalid timestamp.");
  return canonical;
}
export function exactObject(value: unknown, keys?: readonly string[]): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) throw new Error("Object required.");
  const record = value as Record<string, unknown>;
  if (keys && (Object.keys(record).length !== keys.length || keys.some(key => !Object.hasOwn(record, key)))) throw new Error("Unexpected evidence fields.");
  return record;
}

function decode(value: unknown): Evidence {
  const { schemaVersion, organization, projectKey, revision, analysisId, analyzedAt, qualityGate, metrics, referenceUrl } = exactObject(value,
    ["schemaVersion", "organization", "projectKey", "revision", "analysisId", "analyzedAt", "qualityGate", "metrics", "referenceUrl"]);
  if (schemaVersion !== 1 || !publicIdentity(organization) || !publicIdentity(projectKey) || typeof revision !== "string" || !validRevision(revision) ||
      !analysisKey(analysisId) || (qualityGate !== "OK" && qualityGate !== "ERROR" && qualityGate !== "WARN" && qualityGate !== "NONE") ||
      typeof referenceUrl !== "string" || referenceUrl.length > 512) throw new Error("Invalid SonarQube evidence.");
  const url = new URL(referenceUrl);
  const parameter = url.pathname === "/api/qualitygates/project_status" ? "analysisId" : "id";
  const reference = parameter === "analysisId" ? analysisId : projectKey;
  if (url.origin !== "https://sonarcloud.io" || url.username || url.password || url.hash ||
      (parameter === "id" && url.pathname !== "/project/activity" && url.pathname !== "/dashboard") || [...url.searchParams].length !== 1 ||
      url.searchParams.get(parameter) !== reference) throw new Error("Invalid analysis reference.");
  const cleanMetrics: Evidence["metrics"] = {};
  const supplied = exactObject(metrics);
  for (const key of Object.keys(supplied)) if (!Object.hasOwn(SONAR_METRICS, key)) throw new Error("Unknown metric.");
  for (const key of Object.keys(SONAR_METRICS) as Metric[]) {
    if (!Object.hasOwn(supplied, key)) continue;
    const metric = supplied[key];
    if (typeof metric !== "number" || !Number.isFinite(metric) || (key.endsWith("rating") ? metric < 1 || metric > 5 || !Number.isInteger(metric) : metric < 0 || metric > 100)) {
      throw new Error("Invalid metric value.");
    }
    cleanMetrics[key] = metric;
  }
  return { schemaVersion, organization, projectKey, revision, analysisId, analyzedAt: instant(analyzedAt), qualityGate, metrics: cleanMetrics,
    referenceUrl: `${url.origin}${url.pathname}?${new URLSearchParams({ [parameter]: reference })}` };
}

export function assess(input: unknown, expected: Expected, now = Date.now()): Assessment {
  if (input === undefined) return { status: "unavailable", reason: "not-imported" };
  try {
    const evidence = decode(input);
    const age = now - Date.parse(evidence.analyzedAt);
    if (!Number.isFinite(age) || age < 0) throw new Error("Future analysis.");
    if (evidence.organization !== expected.organization || evidence.projectKey !== expected.projectKey) return { status: "mismatched", reason: "project" };
    if (evidence.revision !== expected.revision) return { status: "mismatched", reason: "revision" };
    if (age > MAX_ANALYSIS_AGE_MS) return { status: "stale", reason: "analysis-age" };
    return { status: "available", provenance: "manual-import", independentlyAuthenticated: false, scope: "repository-source", evidence };
  } catch { return { status: "malformed", reason: "invalid-evidence" }; }
}
