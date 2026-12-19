import { normalize, type CampaignConfig } from "../../src/campaign/plan.js";
import { startCampaign } from "../../src/campaign/service.js";
import { fakeSource } from "../repair/fixtures.js";

const config = normalize(JSON.parse(process.argv[2] ?? "null") as CampaignConfig);
if (config.mode !== "mock") throw new Error("Crash probe only accepts mock campaigns.");
await startCampaign(config, { readSource: fakeSource, provider: { mode: "mock", invoke: async () => {
  // Exit without unwinding either workflow, after both durable reservations and before any response.
  process.exit(91);
} } });
process.exitCode = 1;
