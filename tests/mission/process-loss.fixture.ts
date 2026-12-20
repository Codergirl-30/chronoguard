import type { ModelProvider } from "@future-agi/omega-core";
import { runMission } from "../../src/mission/service.js";

const [revision, action] = process.argv.slice(2);
const mission = { revision, mode: "fixture" } as const;
if (action !== "handoff" && action !== "lose-reviewer") throw new Error("Unknown fixture action.");
const result = await runMission(mission, (): ModelProvider => ({
  id: "process-loss-fixture", supports: ["text"], async generate(request) {
    const review = request.messages.some(message => typeof message.content === "string" && message.content.includes('"followUp"'));
    if (action === "lose-reviewer") {
      if (!review) throw new Error("Investigator replayed in restarted process.");
      // Reviewer is charged in SQLite; exit before the model returns a decision.
      process.exit(29);
    }
    if (review) throw new Error("Handoff fixture unexpectedly started review.");
    return { content: '{"probe":"year-rollover"}' };
  }
}), action === "handoff");
if (action !== "handoff" || result.status !== "at-handoff" || result.reservations !== 1) throw new Error("Unexpected fixture result.");
