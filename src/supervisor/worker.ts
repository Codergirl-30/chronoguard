import { resumeJob } from "../orchestration/service.js";
import { resumeRepair } from "../repair/service.js";
import { resumeVerification } from "../verification/workflow.js";
import { observe, validId } from "./jobs.js";

try {
  const [kind, id] = process.argv.slice(2);
  if (!validId.test(id ?? "") || (kind !== "detection" && kind !== "repair" && kind !== "verification")) throw new Error("Invalid worker input.");
  if ((await observe({ kind, id })).disposition === "eligible") {
    if (kind === "detection") await resumeJob(id);
    else if (kind === "verification") await resumeVerification(id);
    else await resumeRepair(id, {
      readSource: async () => { throw new Error("Offline worker cannot prepare a provider request."); },
      invoke: async () => { throw new Error("Offline worker cannot invoke a provider."); }
    }, { offline: true });
  }
} catch { process.exitCode = 1; }
