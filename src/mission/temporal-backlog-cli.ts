import { parseArgs } from "node:util";
import { MissingSnapshot, snapshot } from "../dashboard/snapshot.js";
import { backlogRunId, inspectIsoWeek, isoWeekId, runBacklogCase, temporalFollowUpId } from "./iso-week-workflow.js";
import { backlogCases, backlogTarget } from "./temporal-backlog-evidence.js";

const expanded = isoWeekId("temporal-review-01", true);
const lordHowe = temporalFollowUpId(expanded);
const daily = temporalFollowUpId(lordHowe, "lord-howe-daily");
const prior = [
  ["recurring-anchor-drift", "billing", expanded, "2025-01-31T00:00:00.000Z + 2 monthly periods"],
  ["expiry-elapsed-days-dst", "timezone", expanded, "New York spring grant"],
  ["expiry-utc-calendar-base", "calendar", expanded, "Kolkata monthly grant"],
  ["iso-nonexistent-week", "parsing", expanded, "2024-W53-1"],
  ["sub-hour-schedule-omission", "scheduling", lordHowe, "cross sub-hour gap"],
  ["early-duplicate-daily", "scheduling", daily, "gap target 02:15"]
] as const;

type Report = ReturnType<typeof inspectIsoWeek>;
async function saved(id: string) {
  try { return inspectIsoWeek(id, await snapshot(id)); }
  catch (error) {
    if (error instanceof MissingSnapshot) return null;
    throw error;
  }
}

function receipt(report: Report) {
  const result = report.candidate?.result;
  return { id: report.id, verdict: report.verdict, trace: report.traceId, finished: report.checkpoint?.id,
    baselineAt: report.baseline?.at, baselineCheckpoint: report.baseline?.checkpoint, baselineMismatches: report.baseline?.result.mismatches,
    candidateAt: report.candidate?.at, candidateCheckpoint: report.candidate?.checkpoint, mismatches: result?.mismatches,
    vectors: result?.cases, oracle: result?.oracleFingerprint, decisions: result && "decisions" in result ? result.decisions : [] };
}

async function main(statusOnly: boolean) {
  const old = new Map<string, Report | null>();
  const complete = new Set<string>();
  for (const [key, family, id, input] of prior) {
    if (!old.has(id)) old.set(id, await saved(id));
    const report = old.get(id);
    const before = report?.baseline?.result.observations.find(row => row.input === input);
    const after = report?.candidate?.result.observations.find(row => row.input === input);
    if (report?.verdict === "verified" && before && after && before.expected === after.expected &&
        before.actual !== before.expected && after.actual === after.expected) {
      complete.add(key);
      console.log(JSON.stringify({ case: key, family, status: "retained", input, reference: receipt(report).id, candidateAt: report.candidate?.at }));
    } else console.log(JSON.stringify({ case: key, family, status: "prior-evidence-unverified" }));
  }
  const entries = [];
  for (const entry of backlogCases) {
    const report = await saved(backlogRunId(entry.id));
    if (report?.verdict === "verified") complete.add(entry.id);
    entries.push({ entry, report });
  }
  let verified = 0;
  for (const { entry, report } of entries) {
    const label = { case: entry.id, family: entry.family };
    if (report?.status === "completed") {
      console.log(JSON.stringify({ ...label, status: "retained", ...receipt(report) }));
    } else if (statusOnly || complete.size >= backlogTarget || report?.status === "running" || (report && report.runs >= 3)) {
      console.log(JSON.stringify({ ...label, status: report?.status ?? "pending", ...(report ? receipt(report) : {}) }));
    } else {
      console.log(JSON.stringify({ ...label, status: "selected", at: new Date().toISOString(), resume: Boolean(report) }));
      const finished = await runBacklogCase(entry.id, Boolean(report));
      if (finished.verdict === "verified") { complete.add(entry.id); verified++; }
      console.log(JSON.stringify({ ...label, status: "finished", ...receipt(finished) }));
    }
  }
  console.log(JSON.stringify({ target: backlogTarget, counted: complete.size, newlyVerified: verified,
    remaining: Math.max(0, backlogTarget - complete.size), status: complete.size === backlogTarget ? "verified" : "incomplete" }));
}

try {
  const { values } = parseArgs({ options: { status: { type: "boolean" } } });
  await main(Boolean(values.status));
} catch (error) {
  console.error(error instanceof Error ? error.message : "Temporal backlog execution failed.");
  process.exitCode = 1;
}
