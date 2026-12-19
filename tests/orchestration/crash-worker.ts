import type { JobSpec } from "../../src/orchestration/job.js";

const send = process.send?.bind(process);
if (!send) throw new Error("The crash fixture requires an IPC parent.");
function announce(message: { stage: string } | { ready: true; batchId: string }) {
  send!(message, undefined, undefined, error => {
    if (error) {
      // Report the IPC failure even if the channel itself is broken.
      process.stderr.write(`Crash fixture IPC send failed (${(error as NodeJS.ErrnoException).code ?? "unknown"}).\n`);
      process.exitCode = 1;
    }
  });
}

announce({ stage: "worker-entered" });
const { startJob } = await import("../../src/orchestration/service.js");
announce({ stage: "omega-loaded" });
const spec: JobSpec = JSON.parse(process.argv[2]);
const result = await startJob(spec, {
  onBatchComputed: async batch => {
    if (batch.index === 0) announce({ stage: "first-batch-computed" });
    if (batch.index === 1) {
      announce({ ready: true, batchId: batch.id });
      // The parent kills this process before Omega can commit the second batch.
      await new Promise<never>(() => {});
    }
  }
});
throw new Error(`Crash fixture returned before its batch boundary (${result.status}).`);
