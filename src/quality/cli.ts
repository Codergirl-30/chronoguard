import { parseArgs } from "node:util";
import { importEvidence, qualityForRevision } from "./store.js";
import { validRevision } from "../repair/source.js";
import { runQualityReview } from "./workflow.js";

const usage = `node --import tsx src/quality/cli.ts import --file PATH --revision FULL_SHA --organization KEY --project KEY
node --import tsx src/quality/cli.ts inspect --revision FULL_SHA
node --import tsx src/quality/cli.ts review --revision FULL_SHA --organization KEY --project KEY`;
try {
  const [command, ...args] = process.argv.slice(2);
  if (!command || command === "--help") console.log(usage);
  else {
    const { values } = parseArgs({ args, options: { file: { type: "string" }, revision: { type: "string" }, organization: { type: "string" }, project: { type: "string" } } });
    const { file, revision, organization, project } = values;
    if (!revision || !validRevision(revision)) throw new Error("Full revision required.");
    let result;
    if (command === "import" && file && organization && project) result = await importEvidence(file, { revision, organization, projectKey: project });
    else if (command === "review" && file === undefined && organization && project) {
      const receipt = await runQualityReview({ revision, organization, projectKey: project });
      console.log(JSON.stringify(receipt, null, 2));
      if (receipt.action === "hold-release-review") process.exitCode = 2;
    }
    else if (command === "inspect" && file === undefined && organization === undefined && project === undefined) result = await qualityForRevision(revision);
    else throw new Error("Unexpected command or options.");
    if (result) {
      console.log(JSON.stringify(result, null, 2));
      if (result.status !== "available") process.exitCode = 1;
    }
  }
} catch { console.error(`ChronoGuard: quality evidence options or local storage could not be validated.\n${usage}`); process.exitCode = 1; }
