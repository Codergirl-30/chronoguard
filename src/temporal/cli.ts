import { parseArgs } from "node:util";
import { detectScenarios } from "./detector.js";
import { generateScenarios, type SweepOptions } from "./generator.js";

const usage = `Usage: node --import tsx src/temporal/cli.ts --from YYYY-MM-DD --to YYYY-MM-DD --reference YYYY-MM-DD
  [--seed UINT32] [--limit COUNT] [--zone IANA ...] [--json]

Runs only the synthetic demonstration fixture. Dates select inclusive anchor days;
--reference is required and must lie inside the range. Defaults: seed 1, limit 1000,
zones America/New_York, Europe/London, Asia/Kolkata, and UTC. Findings are reported
without failing the command; invalid arguments fail with a nonzero exit code.`;

function integer(value: string, label: string): number {
  if (!/^\d{1,10}$/.test(value)) throw new RangeError(`${label} must be an unsigned decimal integer.`);
  return Number(value);
}

function main(): void {
  const { values } = parseArgs({ options: {
    from: { type: "string" }, to: { type: "string" }, reference: { type: "string" },
    seed: { type: "string", default: "1" }, limit: { type: "string", default: "1000" },
    zone: { type: "string", multiple: true }, json: { type: "boolean" }, help: { type: "boolean" }
  }, strict: true });
  if (values.help) {
    console.log(usage);
    return;
  }
  if (values.from === undefined || values.to === undefined || values.reference === undefined) {
    throw new RangeError("--from, --to and --reference are required.");
  }
  const settings: SweepOptions = {
    from: values.from, to: values.to, referenceDate: values.reference,
    seed: integer(values.seed, "seed"), limit: integer(values.limit, "limit"), timeZones: values.zone
  };
  const report = detectScenarios(generateScenarios(settings));
  if (values.json) {
    console.log(JSON.stringify({ schemaVersion: 1, settings, ...report }, null, 2));
    return;
  }
  const { totalScenarios, passedScenarios, failedScenarios, executionErrors, unsupportedScenarios } = report.summary;
  console.log(`ChronoGuard demo sweep: ${settings.from} through ${settings.to} (reference ${settings.referenceDate}, seed ${settings.seed})`);
  console.log(`${totalScenarios} scenarios: ${passedScenarios} passed, ${failedScenarios} mismatches, ${executionErrors} execution errors, ${unsupportedScenarios} unsupported`);
  for (const group of report.failureGroups) {
    console.log(`- ${group.category} / ${group.rule}: ${group.reproductions.length} unique reproductions`);
  }
}

try {
  main();
} catch (error) {
  console.error(`ChronoGuard: ${error instanceof Error ? error.message : "sweep failed"}\n${usage}`);
  process.exitCode = 1;
}
