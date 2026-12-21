import { parseArgs } from "node:util";
import type { ModelProvider } from "@future-agi/omega-core";
import { validRevision, gitSourceReader } from "../repair/source.js";
import { liveProvider } from "./agents.js";
import { MissionHalt, runMission } from "./service.js";
import { approvedDiagnosticRevision } from "./pilot-admission.js";
import { ollamaProvider, SMALL_LOCAL_MODEL } from "./ollama.js";

const usage = "node --import tsx src/mission/cli.ts --revision FULL_HEAD --git-exe PATH (--fixture | --local-ollama | --local-ollama-3b | --authorize-live --approved-diagnostic-revision FULL_HEAD) [--stop-at-handoff for fixture or local]";
let failure = `Invalid pilot arguments.\n${usage}`;
try {
  const { values: v } = parseArgs({ options: { revision: { type: "string" }, "git-exe": { type: "string" },
    fixture: { type: "boolean" }, "local-ollama": { type: "boolean" }, "local-ollama-3b": { type: "boolean" }, "authorize-live": { type: "boolean" },
    "approved-diagnostic-revision": { type: "string" }, "stop-at-handoff": { type: "boolean" } } });
  if (!v.revision || !validRevision(v.revision) || !v["git-exe"] || [v.fixture, v["local-ollama"], v["local-ollama-3b"], v["authorize-live"]].filter(Boolean).length !== 1 ||
      (!v["authorize-live"] && v["approved-diagnostic-revision"] !== undefined) || (v["authorize-live"] && v["stop-at-handoff"])) throw new Error(usage);
  const revision = v.revision;
  failure = "Live diagnostic admission refused: a separate, explicitly approved full HEAD revision is required; the previous pilots are held.";
  if (v["authorize-live"] && !approvedDiagnosticRevision(revision, v["approved-diagnostic-revision"])) throw new Error(failure);
  failure = "Git executable preflight failed: supply the normalized absolute path to an installed native Git executable.";
  const readSource = await gitSourceReader(v["git-exe"]);
  failure = "Git source preflight failed: check the full HEAD revision and the tracked source and index.";
  await readSource("billing", revision);
  const key = v["authorize-live"] ? process.env.CHRONOGUARD_PILOT_OPENAI_KEY : undefined;
  failure = "Live pilot credential is missing or malformed in the Node process.";
  if (v["authorize-live"] && (!key || /\s/.test(key))) throw new Error(failure);
  failure = "Mission could not complete; check the local ledger before any further action.";
  const fixture = (): ModelProvider => ({ id: "scripted-fixture", supports: ["text"], async generate(request) {
    return { content: request.messages.some(message => typeof message.content === "string" && message.content.includes('"followUp"')) ?
      '{"cause":"month-overflow","rule":"clamp-target-month"}' : '{"probe":"non-leap-century"}' };
  } });
  const mode = v.fixture ? "fixture" : v["local-ollama"] ? "local" : v["local-ollama-3b"] ? "local-3b" : "live";
  const report = await runMission({ revision, mode }, mode === "fixture" ? fixture : mode === "local" ? ollamaProvider : mode === "local-3b" ? () => ollamaProvider(undefined, SMALL_LOCAL_MODEL) : () => liveProvider(key!), v["stop-at-handoff"]);
  console.log(JSON.stringify(report, null, 2));
  if (report.status === "reviewed" && report.correction?.verdict !== "verified") process.exitCode = 2;
} catch (error) {
  console.error(error instanceof MissionHalt ? error.message : failure);
  process.exitCode = 1;
}
