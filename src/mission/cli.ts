import { parseArgs } from "node:util";
import type { ModelProvider } from "@future-agi/omega-core";
import { gitSourceReader } from "../repair/source.js";
import { liveProvider } from "./agents.js";
import { runMission } from "./service.js";

const usage = "node --import tsx src/mission/cli.ts --revision FULL_HEAD --git-exe PATH (--fixture | --authorize-live) [--stop-at-handoff]";
try {
  const { values: v } = parseArgs({ options: { revision: { type: "string" }, "git-exe": { type: "string" },
    fixture: { type: "boolean" }, "authorize-live": { type: "boolean" }, "stop-at-handoff": { type: "boolean" } } });
  if (!v.revision || !v["git-exe"] || Boolean(v.fixture) === Boolean(v["authorize-live"])) throw new Error(usage);
  const revision = v.revision;
  const readSource = await gitSourceReader(v["git-exe"]);
  await readSource("billing", revision);
  const fixture = (): ModelProvider => ({ id: "scripted-fixture", supports: ["text"], async generate(request) {
    return { content: request.messages.some(message => typeof message.content === "string" && message.content.includes('"followUp"')) ?
      '{"cause":"month-overflow","rule":"clamp-target-month"}' : '{"probe":"non-leap-century"}' };
  } });
  const report = await runMission({ revision, mode: v.fixture ? "fixture" : "live" },
    v.fixture ? fixture : () => liveProvider(process.env.CHRONOGUARD_PILOT_OPENAI_KEY ?? ""), v["stop-at-handoff"]);
  console.log(JSON.stringify(report, null, 2));
  if (report.status === "reviewed" && report.correction?.verdict !== "verified") process.exitCode = 2;
} catch {
  console.error(`Mission refused or stopped with an uncommitted decision. Check inputs and the checkpoint; do not reset a charged reservation.\n${usage}`);
  process.exitCode = 1;
}
