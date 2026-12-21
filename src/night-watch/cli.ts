import { parseArgs } from "node:util";
import type { Dependencies } from "../campaign/service.js";
import { gitSourceReader } from "../repair/source.js";
import { tirionAdapter } from "../repair/tirion.js";
import { allows3bOptions, overnightOllamaGuard } from "./ollama-guard.js";
import { checked, watchId } from "./plan.js";
import { exportWatch, inspectWatch } from "./report.js";
import { resumeWatch, startWatch } from "./service.js";

const usage = `node --import tsx src/night-watch/cli.ts start --mode rehearsal|overnight --revision FULL_HEAD --label SLUG --git-exe PATH
node --import tsx src/night-watch/cli.ts inspect --watch ID
node --import tsx src/night-watch/cli.ts resume --watch ID --git-exe PATH
node --import tsx src/night-watch/cli.ts export --watch ID
Overnight live start: add --authorize-live --request-budget 1-6 --tirion-exe PATH --tirion-workspace EMPTY_DIR [--tirion-home DIR].
Local 3B overnight start and resume: add --local-3b (no hosted options).
Live resume requires native options and explicit authorization again; never pass a new budget. Without authorization, remaining offline work can proceed.`;
try {
  const [command, ...args] = process.argv.slice(2);
  if (!command || command === "--help") console.log(usage);
  else if (command === "inspect" || command === "export") {
    const { values } = parseArgs({ args, options: { watch: { type: "string" } } });
    if (!values.watch) throw new Error("Watch ID required.");
    const result = command === "inspect" ? await inspectWatch(values.watch) : await exportWatch(values.watch);
    console.log(JSON.stringify(result, null, 2));
  } else {
    if (command !== "start" && command !== "resume") throw new Error("Unknown command.");
    const { values: v } = parseArgs({ args, options: { watch: { type: "string" }, mode: { type: "string" }, revision: { type: "string" }, label: { type: "string" },
      "git-exe": { type: "string" }, "local-3b": { type: "boolean" }, "authorize-live": { type: "boolean" }, "request-budget": { type: "string" },
      "tirion-exe": { type: "string" }, "tirion-workspace": { type: "string" }, "tirion-home": { type: "string" } } });
    if ((v["local-3b"] && !allows3bOptions(command, v.mode, Boolean(v["authorize-live"]))) || !v["git-exe"] || (command === "start" ? v.watch || (v.mode !== "rehearsal" && v.mode !== "overnight") || !v.revision || !v.label :
        !v.watch || [v.mode, v.revision, v.label, v["request-budget"]].some(value => value !== undefined)) ||
        (!v["authorize-live"] && [v["request-budget"], v["tirion-exe"], v["tirion-workspace"], v["tirion-home"]].some(value => value !== undefined)) ||
        (v["authorize-live"] && (!v["tirion-exe"] || !v["tirion-workspace"] || (command === "start" && !/^[1-6]$/.test(v["request-budget"] ?? ""))))) throw new Error("Invalid options.");
    const config = command === "start" ? checked({ revision: v.revision!, label: v.label!, mode: v.mode as "rehearsal" | "overnight",
      provider: v["authorize-live"] ? "live" : "offline", budget: Number(v["request-budget"] ?? 0),
      ...(v["local-3b"] ? { local3b: true as const } : {}) }) : null;
    if (!config && v["local-3b"]) {
      const stored = await inspectWatch(v.watch!);
      if (stored.mode !== "overnight" || stored.provider.mode !== "offline" || !Object.hasOwn(stored, "calendarMission")) {
        throw new Error("Stored watch does not authorize local 3B work.");
      }
    }
    if (!config && v["authorize-live"] && (await inspectWatch(v.watch!)).provider.mode !== "live") throw new Error("Stored authorization does not allow live work.");
    const deps: Dependencies = { readSource: await gitSourceReader(v["git-exe"]) };
    if (v["authorize-live"]) deps.provider = { mode: "live", invoke: await tirionAdapter({ executable: v["tirion-exe"]!, workspace: v["tirion-workspace"]!, home: v["tirion-home"] }) };
    const drain = new AbortController();
    const stop = () => drain.abort();
    process.on("SIGINT", stop); process.on("SIGTERM", stop);
    try {
      console.error(JSON.stringify({ event: "watch-selected", watchId: config ? watchId(config) : v.watch }));
      const controls = { signal: drain.signal, ...(v["local-3b"] ? { calendarGuard: overnightOllamaGuard(drain.signal) } : {}) };
      const result = config ? await startWatch(config, deps, controls) : await resumeWatch(v.watch!, deps, controls);
      console.log(JSON.stringify(result, null, 2));
      if (result.status !== "completed") process.exitCode = result.status === "interrupted" ? 2 : 1;
    } finally { process.off("SIGINT", stop); process.off("SIGTERM", stop); }
  }
} catch { console.error(`ChronoGuard: watch options, revision, authorization, or local ledger could not be validated.\n${usage}`); process.exitCode = 1; }
