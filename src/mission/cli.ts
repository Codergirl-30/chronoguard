import { parseArgs } from "node:util";
import type { ModelProvider } from "@future-agi/omega-core";
import { validRevision, gitSourceReader } from "../repair/source.js";
import { liveProvider } from "./agents.js";
import { MissionHalt, runMission } from "./service.js";
import { approvedDiagnosticRevision } from "./pilot-admission.js";

const usage = "node --import tsx src/mission/cli.ts --revision FULL_HEAD --git-exe PATH (--fixture [--stop-at-handoff] | --authorize-live --approved-diagnostic-revision FULL_HEAD)";
let failure = `Invalid pilot arguments.\n${usage}`;
try {
  const { values: v } = parseArgs({ options: { revision: { type: "string" }, "git-exe": { type: "string" },
    fixture: { type: "boolean" }, "authorize-live": { type: "boolean" }, "approved-diagnostic-revision": { type: "string" }, "stop-at-handoff": { type: "boolean" } } });
  if (!v.revision || !validRevision(v.revision) || !v["git-exe"] || Boolean(v.fixture) === Boolean(v["authorize-live"]) ||
      (v.fixture && v["approved-diagnostic-revision"] !== undefined) || (v["authorize-live"] && v["stop-at-handoff"])) throw new Error(usage);
  const revision = v.revision;
  failure = "Live diagnostic admission refused: a separate, explicitly approved full HEAD revision is required; the historical pilot is held.";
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
  const report = await runMission({ revision, mode: v.fixture ? "fixture" : "live" },
    v.fixture ? fixture : () => liveProvider(key!), v["stop-at-handoff"]);
  console.log(JSON.stringify(report, null, 2));
  if (report.status === "reviewed" && report.correction?.verdict !== "verified") process.exitCode = 2;
} catch (error) {
  console.error(error instanceof MissionHalt ? error.message : failure);
  process.exitCode = 1;
}
