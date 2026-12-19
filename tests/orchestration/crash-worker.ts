import { startJob } from "../../src/orchestration/service.js";
import type { JobSpec } from "../../src/orchestration/job.js";

if (!process.send) throw new Error("The crash fixture requires an IPC parent.");
const spec: JobSpec = JSON.parse(process.argv[2]);
await startJob(spec, {
  onBatchComputed: async batch => {
    if (batch.index === 1) {
      process.send?.({ ready: true, batchId: batch.id });
      // The parent kills this process before Omega can commit the second batch.
      await new Promise<never>(() => {});
    }
  }
});
