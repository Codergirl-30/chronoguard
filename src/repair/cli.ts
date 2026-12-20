import { parseArgs } from "node:util";
import { inspectRepair, resumeRepair, startRepair } from "./service.js";
import { gitSourceReader, isCategory } from "./source.js";
import { repairId } from "./store.js";
import { tirionAdapter } from "./tirion.js";

const usage = `Usage: node --import tsx src/repair/cli.ts <command> [options]
  start --detection ID [--interrupt-after N] <native options> [--json]
  inspect --repair ID [--json]
  resume --repair ID [--interrupt-after N] <native options> [--json]
  live-smoke --detection ID --category auth|billing|scheduler <native options> [--json]
Native options: --tirion-exe PATH --git-exe PATH --tirion-workspace EMPTY_DIR [--tirion-home EXISTING_DIR]
Only explicit start, resume and live-smoke perform provider calls. live-smoke has a one-attempt budget.
All accepted candidates remain pending isolated verification; they are never applied.`;

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  if (!command || command === "--help") { console.log(usage); return; }
  if (command === "inspect") {
    const { values } = parseArgs({ args, options: { repair: { type: "string" }, json: { type: "boolean" } } });
    if (!values.repair) throw new Error("inspect requires --repair.");
    print(await inspectRepair(values.repair), values.json);
    return;
  }
  if (command !== "start" && command !== "resume" && command !== "live-smoke") throw new Error("Unknown repair command.");
  const { values } = parseArgs({ args, options: {
    detection: { type: "string" }, repair: { type: "string" }, category: { type: "string" }, json: { type: "boolean" },
    "interrupt-after": { type: "string" }, "tirion-exe": { type: "string" }, "git-exe": { type: "string" },
    "tirion-workspace": { type: "string" }, "tirion-home": { type: "string" }
  } });
  const selection = command === "live-smoke" ? values.category : null;
  if ((command === "live-smoke" && (!isCategory(selection) || values["interrupt-after"] !== undefined)) ||
      (command !== "live-smoke" && values.category !== undefined)) throw new Error("Only live-smoke takes --category and cannot request interruption.");
  if (command === "resume" ? !values.repair || values.detection : !values.detection || values.repair) throw new Error("Use --detection for start/live-smoke or --repair for resume.");
  const interrupt = values["interrupt-after"];
  if (interrupt !== undefined && !/^[1-9][0-9]?$/.test(interrupt)) throw new Error("interrupt-after must be 1–32 checkpoints.");
  if (!values["tirion-exe"] || !values["git-exe"] || !values["tirion-workspace"]) throw new Error("Native executable paths and a separate empty Tirion workspace are required.");
  const drain = new AbortController();
  const stop = () => drain.abort();
  const deps = {
    live: { campaignId: null }, signal: drain.signal,
    readSource: await gitSourceReader(values["git-exe"]),
    invoke: await tirionAdapter({ executable: values["tirion-exe"], workspace: values["tirion-workspace"], home: values["tirion-home"] })
  };
  const controls = { interruptAfter: interrupt === undefined ? undefined : Number(interrupt) };
  const id = command === "resume" ? values.repair! : repairId(values.detection!);
  if (!values.json) console.log(`Repair ID: ${id}`);
  process.on("SIGINT", stop); process.on("SIGTERM", stop);
  try {
    const result = command === "resume" ? await resumeRepair(id, deps, controls) :
      await startRepair(values.detection!, isCategory(selection) ? selection : null, deps, controls);
    print(result, values.json);
    if (result.status !== "completed" || (command === "live-smoke" && result.summary.pendingVerification !== 1)) process.exitCode = 1;
  } finally { process.off("SIGINT", stop); process.off("SIGTERM", stop); }
}

function print(result: Awaited<ReturnType<typeof inspectRepair>>, json = false): void {
  if (json) { console.log(JSON.stringify({ schemaVersion: 1, ...result }, null, 2)); return; }
  console.log(`${result.repairId}: ${result.status} (run ${result.run})`);
  if (result.checkpoint) console.log(`Checkpoint ${result.checkpoint.id}: ${result.checkpoint.phase}, next ${result.checkpoint.nextNodes.join(", ") || "none"}`);
  for (const { category, attempts } of result.categories) {
    console.log(`- ${category}: ${attempts.map(item => item.status === "rejected" ? item.reason : item.status).join(", ") || "not attempted"}`);
  }
}

try { await main(); }
catch (error) {
  const code = (error as NodeJS.ErrnoException).code;
  console.error(`ChronoGuard: ${code ? "Invalid CLI options or local access failed." : error instanceof Error ? error.message : "Repair command failed."}\n${usage}`);
  process.exitCode = 1;
}
