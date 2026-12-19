import { performance } from "node:perf_hooks";
import { setTimeout as wait } from "node:timers/promises";
import { KINDS, observe, validId, type Disposition, type Job, type Observation } from "./jobs.js";
import { release, reserve } from "./ledger.js";
import { launchWorker, type Launch, type WorkerOutcome } from "./process.js";

export const MAX_JOBS = 16;
export const DEFAULT_DEADLINE = 75_000;
type Outcome = Exclude<Disposition, "eligible"> | "retry-exhausted" | "shutdown" | "worker-unconfirmed" | "accounting-error" | "supervisor-active";
export interface Event {
  event: "observed" | "backoff" | "attempt" | "worker-exit" | "finished";
  kind: Job["kind"]; id: string; elapsedMs: number; attempts: number;
  observation?: Observation; worker?: WorkerOutcome; outcome?: Outcome; delayMs?: number;
}
export interface Options {
  deadlineMs?: number;
  signal?: AbortSignal;
  log?: (event: Event) => void;
  /** Trusted test seam only; the CLI always uses the fixed worker. */
  launch?: Launch;
}

export async function supervise(jobs: readonly Job[], options: Options = {}) {
  const deadlineMs = options.deadlineMs ?? DEFAULT_DEADLINE;
  if (!Number.isInteger(deadlineMs) || deadlineMs < 1_000 || deadlineMs > 120_000) throw new Error("Worker deadline must be 1000–120000 ms.");
  if (!jobs.length || jobs.length > MAX_JOBS || jobs.some(job => !KINDS.includes(job.kind) || !validId.test(job.id))) throw new Error("Invalid explicit job selection.");
  const unique = [...new Map(jobs.map(job => [`${job.kind}:${job.id}`, job])).values()];
  const started = performance.now();
  const outcomes = [];
  for (const job of unique) outcomes.push(await recover(job, options, deadlineMs));
  return { elapsedMs: Math.round(performance.now() - started), duplicatesIgnored: jobs.length - unique.length,
    attemptsStarted: outcomes.reduce((sum, row) => sum + row.attemptsStarted, 0), outcomes };
}

async function recover(job: Job, { signal, log, launch = launchWorker }: Options, deadlineMs: number) {
  const started = performance.now();
  let attempts = 0, attemptsStarted = 0;
  const say = (event: Event["event"], detail: Partial<Event> = {}) => {
    log?.({ ...job, event, elapsedMs: Math.round(performance.now() - started), attempts, ...detail });
  };
  const finish = (outcome: Outcome) => {
    say("finished", { outcome });
    return { ...job, outcome, attempts, attemptsStarted, elapsedMs: Math.round(performance.now() - started) };
  };
  while (!signal?.aborted) {
    const observation = await observe(job);
    say("observed", { observation });
    if (observation.disposition !== "eligible") return finish(observation.disposition);
    if (signal?.aborted) break;
    try {
      const claim = await reserve(job);
      attempts = claim.attempts;
      if (claim.kind === "uncertain") return finish("worker-unconfirmed");
      if (claim.kind === "busy") return finish("supervisor-active");
      if (claim.kind === "exhausted") return finish("retry-exhausted");
      if (claim.kind === "wait") {
        say("backoff", { delayMs: claim.delay });
        try { await wait(claim.delay, undefined, { signal }); }
        catch (error) { if (!signal?.aborted) throw error; }
        continue;
      }
      // The initial observation can age while another supervisor or manual worker runs.
      const current = await observe(job);
      if (current.disposition !== "eligible") {
        await release(job, attempts);
        say("observed", { observation: current });
        return finish(current.disposition);
      }
      let worker: WorkerOutcome = "spawn-failed";
      if (!signal?.aborted) {
        attemptsStarted++;
        say("attempt");
        try { worker = await launch(job, deadlineMs); } catch { /* sanitized launch failure */ }
        say("worker-exit", { worker });
      }
      await release(job, attempts, worker === "termination-unconfirmed");
      if (worker === "termination-unconfirmed") return finish("worker-unconfirmed");
    } catch { return finish("accounting-error"); }
  }
  return finish("shutdown");
}
