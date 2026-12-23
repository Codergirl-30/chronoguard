import { parseArgs } from "node:util";
import { inspectIsoWeek, isoWeekId, runIsoWeek, temporalFollowUpId } from "./iso-week-workflow.js";
import { selectDailyFollowUp, selectTemporalFollowUp } from "./temporal-evidence.js";
import { idPattern, snapshot } from "../dashboard/snapshot.js";

try {
  const { values } = parseArgs({ options: { label: { type: "string" }, resume: { type: "boolean" }, expanded: { type: "boolean" }, "follow-up": { type: "string" } } });
  const parentId = values["follow-up"];
  if (parentId !== undefined ? !idPattern.test(parentId) || values.label !== undefined || values.expanded : !values.label) {
    throw new Error("Specify --label LABEL [--expanded] or --follow-up ID; either accepts --resume.");
  }
  const report = parentId ? await (async () => {
    const parent = inspectIsoWeek(parentId, await snapshot(parentId));
    const result = parent.candidate?.result;
    const next = parent.status === "completed" && parent.verdict === "verified" && result && parent.baseline && "decisions" in result
      ? selectTemporalFollowUp(result) ?? selectDailyFollowUp(parent.baseline.result, result) : null;
    if (!next) throw new Error("No documented follow-up is indicated by this completed dossier.");
    return { ...await runIsoWeek(temporalFollowUpId(parentId, next), values.resume, undefined, next), parentId };
  })() : await runIsoWeek(isoWeekId(values.label!, values.expanded), values.resume, undefined, values.expanded);
  console.log(JSON.stringify(report, null, 2));
  if (report.verdict !== "verified") process.exitCode = 2;
} catch (error) {
  console.error(error instanceof Error ? error.message : "ISO week investigation failed.");
  process.exitCode = 1;
}
