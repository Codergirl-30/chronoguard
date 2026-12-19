import { parseArgs } from "node:util";
import { KINDS, type Job } from "./jobs.js";
import { supervise } from "./service.js";

const usage = "node --import tsx src/supervisor/cli.ts --job detection:ID [--job repair:ID] [--job verification:ID] [--deadline-ms 75000]";
try {
  const { values } = parseArgs({ options: { job: { type: "string", multiple: true }, "deadline-ms": { type: "string" }, help: { type: "boolean" } } });
  if (values.help) console.log(usage);
  else {
    const jobs = (values.job ?? []).map((value): Job => {
      const [kind, id, ...extra] = value.split(":");
      const match = KINDS.find(item => item === kind);
      if (!match || !id || extra.length) throw new Error("Invalid selection.");
      return { kind: match, id };
    });
    const bound = values["deadline-ms"];
    if (bound !== undefined && !/^\d{4,6}$/.test(bound)) throw new Error("Invalid deadline.");
    const shutdown = new AbortController();
    const stop = () => shutdown.abort();
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
    try {
      const result = await supervise(jobs, { signal: shutdown.signal, deadlineMs: bound === undefined ? undefined : Number(bound),
        log: event => console.log(JSON.stringify(event)) });
      console.log(JSON.stringify({ event: "summary", ...result }));
      if (shutdown.signal.aborted) process.exitCode = 130;
      else if (result.outcomes.some(row => row.outcome !== "completed")) process.exitCode = 1;
    } finally {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
    }
  }
} catch { console.error(`ChronoGuard: invalid options or supervisor startup failure.\n${usage}`); process.exitCode = 1; }
