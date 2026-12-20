import type * as Admission from "../../src/repair/live-admission.js";

const [moduleUrl, repairId, action] = process.argv.slice(2);
const gate = await import(moduleUrl) as typeof Admission;
const result = await gate.invokeAdmitted(repairId, { campaignId: null }, async () => {
  if (action === "crash") process.exit(0); // SQLite committed; no termination acknowledgement ran.
  throw new Error("A held invocation was incorrectly dispatched.");
});
if (action === "crash" || result.ok || result.reason !== "unsafe-result") process.exitCode = 1;
