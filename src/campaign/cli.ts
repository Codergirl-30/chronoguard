import { parseArgs } from "node:util";
import { gitSourceReader } from "../repair/source.js";
import { tirionAdapter } from "../repair/tirion.js";
import { campaignId, normalize } from "./plan.js";
import { inspectCampaign, resumeCampaign, startCampaign, type Dependencies } from "./service.js";

const usage = `node --import tsx src/campaign/cli.ts start --revision FULL_HEAD --git-exe ABSOLUTE_PATH [--profile rehearsal|extended] [--first-year YYYY] [--years N] [--seed N] [--limit N]
node --import tsx src/campaign/cli.ts inspect --campaign ID
node --import tsx src/campaign/cli.ts resume --campaign ID --git-exe ABSOLUTE_PATH
Live start requires --authorize-live --request-budget N --tirion-exe PATH --tirion-workspace EMPTY_DIR [--tirion-home DIR].
Live resume requires --authorize-live and the native Tirion paths again; its persisted budget cannot be changed. Default start is offline.
JSON report goes to stdout. Add --progress on start/resume for sanitized JSONL events on stderr.`;

const numeric = (raw: string | undefined, fallback: number) => {
  if (raw === undefined) return fallback;
  if (!/^(0|[1-9][0-9]{0,9})$/.test(raw)) throw new Error("Invalid integer option.");
  return Number(raw);
};
async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (!command || command === "--help") { console.log(usage); return; }
  if (command === "inspect") {
    const { values } = parseArgs({ args, options: { campaign: { type: "string" } } });
    if (!values.campaign) throw new Error("Missing campaign identity.");
    console.log(JSON.stringify(await inspectCampaign(values.campaign), null, 2));
    return;
  }
  if (command !== "start" && command !== "resume") throw new Error("Invalid campaign command.");
  const { values: v } = parseArgs({ args, options: { campaign: { type: "string" }, revision: { type: "string" },
    "git-exe": { type: "string" }, profile: { type: "string" }, "first-year": { type: "string" }, years: { type: "string" }, seed: { type: "string" }, limit: { type: "string" },
    "authorize-live": { type: "boolean" }, "request-budget": { type: "string" }, "tirion-exe": { type: "string" },
    "tirion-workspace": { type: "string" }, "tirion-home": { type: "string" }, progress: { type: "boolean" } } });
  if (!v["git-exe"] || (command === "start" ? !v.revision || v.campaign : !v.campaign ||
      [v.revision, v.profile, v["first-year"], v.years, v.seed, v.limit, v["request-budget"]].some(value => value !== undefined))) throw new Error("Invalid start or resume options.");
  if ((v.profile && v.profile !== "rehearsal" && v.profile !== "extended") ||
      (!v["authorize-live"] && [v["request-budget"], v["tirion-exe"], v["tirion-workspace"], v["tirion-home"]].some(value => value !== undefined)) ||
      (v["authorize-live"] && (!v["tirion-exe"] || !v["tirion-workspace"] || (command === "start" && !v["request-budget"])))) throw new Error("Invalid profile or live authorization.");
  const config = command === "start" ? normalize({ revision: v.revision!, mode: v["authorize-live"] ? "live" : "offline",
    requestBudget: numeric(v["request-budget"], 0), firstYear: numeric(v["first-year"], 2028), years: numeric(v.years, v.profile === "extended" ? 4 : 1),
    seed: numeric(v.seed, 42), limit: numeric(v.limit, 1000) }) : null;
  if (command === "resume" && (await inspectCampaign(v.campaign!)).configuration.mode !== (v["authorize-live"] ? "live" : "offline")) throw new Error("Provider authorization does not match the stored campaign.");
  const deps: Dependencies = { readSource: await gitSourceReader(v["git-exe"]) };
  if (v["authorize-live"]) deps.provider = { mode: "live", invoke: await tirionAdapter({ executable: v["tirion-exe"]!, workspace: v["tirion-workspace"]!, home: v["tirion-home"] }) };
  const drain = new AbortController();
  const stop = () => drain.abort();
  process.on("SIGINT", stop); process.on("SIGTERM", stop);
  try {
    if (v.progress) console.error(JSON.stringify({ event: "campaign-selected", campaignId: config ? campaignId(config) : v.campaign }));
    const controls = { signal: drain.signal, log: v.progress ? (event: unknown) => console.error(JSON.stringify(event)) : undefined };
    const result = config ? await startCampaign(config, deps, controls) : await resumeCampaign(v.campaign!, deps, controls);
    console.log(JSON.stringify(result, null, 2));
    if (result.status !== "completed") process.exitCode = result.status === "interrupted" ? 2 : 1;
  } finally { process.off("SIGINT", stop); process.off("SIGTERM", stop); }
}
try { await main(); }
catch { console.error(`ChronoGuard: campaign admission, ownership, or local checkpoint validation failed.\n${usage}`); process.exitCode = 1; }
