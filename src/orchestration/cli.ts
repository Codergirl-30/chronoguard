import { parseArgs } from "node:util";
import { checkedSpec, jobIdFor } from "./job.js";
import { inspectJob, resumeJob, startJob } from "./service.js";

const usage = `Usage: node --import tsx src/orchestration/cli.ts <command> [options]
  start --from YYYY-MM-DD --to YYYY-MM-DD --reference YYYY-MM-DD --revision GIT_OID
        [--seed N] [--limit N] [--batch-size N] [--interrupt-after BATCHES] [--json]
  inspect --job JOB_ID [--json]
  resume --job JOB_ID [--interrupt-after BATCHES] [--json]

Defaults: seed 1, limit 1000, batch size 50. A requested interruption exits after a
committed batch checkpoint. Inspect --json includes the structured report when persisted.`;

function integer(value: string, label: string): number {
  if (!/^\d{1,10}$/.test(value)) throw new RangeError(`${label} must be an unsigned decimal integer.`);
  return Number(value);
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  if (command === undefined || command === "--help") { console.log(usage); return; }
  const common = { json: { type: "boolean" } } as const;
  const interruption = { "interrupt-after": { type: "string" } } as const;
  let result: Awaited<ReturnType<typeof inspectJob>>;
  switch (command) {
    case "start": {
      const { values } = parseArgs({ args, options: { ...common, ...interruption,
        from: { type: "string" }, to: { type: "string" }, reference: { type: "string" }, revision: { type: "string" },
        seed: { type: "string", default: "1" }, limit: { type: "string", default: "1000" },
        "batch-size": { type: "string", default: "50" }
      } });
      if (!values.from || !values.to || !values.reference || !values.revision) {
        throw new Error("start requires --from, --to, --reference and --revision.");
      }
      const spec = checkedSpec({ from: values.from, to: values.to, referenceDate: values.reference, sourceRevision: values.revision,
        seed: integer(values.seed, "seed"), limit: integer(values.limit, "limit"), batchSize: integer(values["batch-size"], "batch-size") });
      // The caller will know the stable ID even if interrupted before terminal output.
      if (!values.json) console.log(`Job ID: ${jobIdFor(spec)}`);
      result = await startJob(spec, { interruptAfter: values["interrupt-after"] === undefined ? undefined : integer(values["interrupt-after"], "interrupt-after") });
      print(result, "started", values.json);
      break;
    }
    case "inspect": {
      const { values } = parseArgs({ args, options: { ...common, job: { type: "string" } } });
      if (!values.job) throw new Error("inspect requires --job.");
      result = await inspectJob(values.job);
      print(result, "inspected", values.json);
      break;
    }
    case "resume": {
      const { values } = parseArgs({ args, options: { ...common, ...interruption, job: { type: "string" } } });
      if (!values.job) throw new Error("resume requires --job.");
      result = await resumeJob(values.job, { interruptAfter: values["interrupt-after"] === undefined ? undefined : integer(values["interrupt-after"], "interrupt-after") });
      print(result, "resumed", values.json);
      break;
    }
    default: throw new Error("Expected start, inspect or resume.");
  }
  if (result.status === "failed") process.exitCode = 1;
}

function print(result: Awaited<ReturnType<typeof inspectJob>>, action: string, json = false): void {
  if (json) { console.log(JSON.stringify({ action, ...result }, null, 2)); return; }
  console.log(`${action}: ${result.jobId}: ${result.status} (attempt ${result.attempts}${result.resumed ? ", resumed" : ""})`);
  console.log(`${result.scenariosProcessed}/${result.scenariosPlanned ?? "?"} scenarios across ${result.batchesCompleted} committed batches`);
  if (result.checkpoint) console.log(`Checkpoint ${result.checkpoint.id}: ${result.checkpoint.phase}, superstep ${result.checkpoint.superstep}; next: ${result.checkpoint.nextNodes.join(", ") || "none"}`);
  if (result.interruption) console.log(`Interruption: ${result.interruption}`);
  if (result.failure) console.log(`Failure: ${result.failure}`);
  if (result.report) {
    console.log(`Evidence SHA-256: ${result.evidenceFingerprint}`);
    console.log(JSON.stringify(result.report.summary));
    for (const group of result.report.failureGroups) console.log(`- ${group.category}/${group.rule}: ${group.reproductions.length} unique reproductions`);
  }
}

try { await main(); }
catch (error) {
  // Do not echo parseArgs' raw arguments or SQLite/OS error details.
  const code = (error as NodeJS.ErrnoException).code;
  const message = code?.startsWith("ERR_PARSE_ARGS_") ? "Invalid command options." :
    code ? "Local job storage or runner error." : error instanceof Error ? error.message : "Job command failed.";
  console.error(`ChronoGuard: ${message}\n${usage}`);
  process.exitCode = 1;
}
