import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { REPO_ROOT } from "../repair/native.js";
import type { Job } from "./jobs.js";

export type WorkerOutcome = "exited" | "nonzero-exit" | "terminated" | "deadline" | "spawn-failed" | "termination-unconfirmed";
export type Launch = (job: Job, deadlineMs: number) => Promise<WorkerOutcome>;
const worker = fileURLToPath(new URL("./worker.ts", import.meta.url));

export const launchWorker: Launch = (job, deadlineMs) => new Promise(resolve => {
  const child = spawn(process.execPath, ["--import", "tsx", worker, job.kind, job.id], {
    cwd: REPO_ROOT, env: { TSX_DISABLE_CACHE: "1" }, shell: false, windowsHide: true, stdio: "ignore"
  });
  let expired = false, spawned = false;
  let reaper: ReturnType<typeof setTimeout> | undefined;
  const finish = (outcome: WorkerOutcome) => {
    clearTimeout(timer);
    clearTimeout(reaper);
    resolve(outcome);
  };
  const timer = setTimeout(() => {
    expired = true;
    // Only the child created above is signaled; never signal a PID from persisted data.
    reaper = setTimeout(() => { child.unref(); finish("termination-unconfirmed"); }, 3_000);
    try { child.kill("SIGKILL"); } catch { /* wait for close or the reaper bound */ }
  }, deadlineMs);
  child.once("spawn", () => { spawned = true; });
  child.on("error", () => { if (!spawned) finish("spawn-failed"); });
  child.once("close", (code, signal) => finish(expired ? "deadline" : signal ? "terminated" : code === 0 ? "exited" : "nonzero-exit"));
});
