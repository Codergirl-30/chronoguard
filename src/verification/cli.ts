import { parseArgs } from "node:util";
import { inspectVerification, resumeVerification, startVerification } from "./workflow.js";

const usage = `Usage: node --import tsx src/verification/cli.ts <command> [options]
  start --repair REPAIR_ID [--interrupt-after N]
  inspect --verification VERIFICATION_ID
  resume --verification VERIFICATION_ID [--interrupt-after N]
Outputs JSON. No provider calls, generated-code execution, or patch application.`;

try {
  const [command, ...args] = process.argv.slice(2);
  if (!command || command === "--help") console.log(usage);
  else {
    if (command !== "start" && command !== "inspect" && command !== "resume") throw new Error("Unknown verification command.");
    const { values } = parseArgs({ args, options: {
      ...(command === "start" ? { repair: { type: "string" } } as const : { verification: { type: "string" } } as const),
      ...(command === "inspect" ? {} : { "interrupt-after": { type: "string" } } as const)
    } });
    const idKey = command === "start" ? "repair" : "verification";
    const id = (values as Record<string, unknown>)[idKey];
    if (typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id)) throw new Error("Expected a 64-digit lowercase hexadecimal ID.");
    const after = values["interrupt-after"];
    if (after !== undefined && (typeof after !== "string" || !/^[1-9]$/.test(after))) throw new Error("interrupt-after must be 1–9.");
    const controls = { interruptAfter: after === undefined ? undefined : Number(after) };
    const result = command === "start" ? await startVerification(id, controls) : command === "resume" ?
      await resumeVerification(id, controls) : await inspectVerification(id);
    console.log(JSON.stringify(result, null, 2));
    if (result.status === "failed" || (result.report && result.report.verdict !== "passed")) process.exitCode = 1;
  }
} catch (error) {
  console.error(`ChronoGuard verification: ${error instanceof Error && !("code" in error) ? error.message : "Invalid options or local storage failure."}`);
  process.exitCode = 1;
}
