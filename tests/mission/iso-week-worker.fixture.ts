import { runIsoWeek } from "../../src/mission/iso-week-workflow.js";

const [id, action] = process.argv.slice(2);
if (!process.send || !["interrupt", "resume"].includes(action)) throw new Error("Expected a recovery test controller.");
const send = process.send.bind(process);
const report = await runIsoWeek(id, action === "resume", async receipt => {
  send({ kind: "stage", receipt });
  if (action === "interrupt" && receipt.stage === "baseline") {
    // Fixture-only barrier: the parent terminates this process after SQLite has committed.
    await new Promise<void>(resolve => process.once("disconnect", resolve));
  }
});
await new Promise<void>((resolve, reject) => send({ kind: "report", report }, (error: Error | null) => error ? reject(error) : resolve()));
