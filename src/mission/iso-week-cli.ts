import { parseArgs } from "node:util";
import { isoWeekId, runIsoWeek } from "./iso-week-workflow.js";

try {
  const { values } = parseArgs({ options: { label: { type: "string" }, resume: { type: "boolean" } } });
  if (!values.label) throw new Error("Specify --label LABEL [--resume].");
  const report = await runIsoWeek(isoWeekId(values.label), values.resume);
  console.log(JSON.stringify(report, null, 2));
  if (report.verdict !== "verified") process.exitCode = 2;
} catch (error) {
  console.error(error instanceof Error ? error.message : "ISO week investigation failed.");
  process.exitCode = 1;
}
