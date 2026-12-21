import { setTimeout as sleep } from "node:timers/promises";
import type { Dependencies } from "../campaign/service.js";
import { openJobStore, ownerAlive } from "../orchestration/store.js";
import { qualityForRevision } from "../quality/store.js";
import { sha256, TARGET } from "../repair/source.js";
import { bindLiveWatch, type WatchBinding } from "../repair/live-admission.js";
import { repairId } from "../repair/store.js";
import { partitions } from "../campaign/plan.js";
import { backoffMs } from "../supervisor/ledger.js";
import { advanceCalendar, calendarMission, readCalendar, type CalendarGuard, type CalendarReceipt } from "./calendar.js";
import { existingCampaign, invokeCampaign, receipt } from "./campaign.js";
import { checked, schedule, watchId, type Config } from "./plan.js";
import { project, runtimeLog } from "./report.js";
import { decode, encode, RETRIES, terminal, type Event, type State, type Task } from "./store.js";

export interface Clock { now(): number; wait(ms: number, signal?: AbortSignal): Promise<void> }
const wall: Clock = { now: Date.now, wait: async (ms, signal) => { await sleep(ms, undefined, { signal }); } };
export interface Controls { signal?: AbortSignal; clock?: Clock; calendarGuard?: CalendarGuard;
  /** Trusted test seam: exercises the gap between a completed child and its parent commit. */
  afterChild?: (task: Task["id"]) => Promise<void> }

export function startWatch(config: Config, deps: Dependencies, controls: Controls = {}) {
  return drive(watchId(config), checked(config), deps, controls);
}
export function resumeWatch(id: string, deps: Dependencies, controls: Controls = {}) { return drive(id, null, deps, controls); }

async function drive(id: string, fresh: Config | null, deps: Dependencies, { signal, clock = wall, afterChild, calendarGuard }: Controls) {
  if (fresh?.provider !== undefined && fresh.provider !== "offline" && deps.provider?.mode !== fresh.provider) throw new Error("Explicit watch provider authorization required.");
  const store = await openJobStore(id, fresh !== null);
  try {
    const previous = await store.get(id);
    const config = fresh ?? (previous && decode(id, previous).config);
    if (!config) throw new Error("Unknown Night Watch ID.");
    if ((deps.provider && deps.provider.mode !== config.provider) || (config.mode === "overnight" && clock !== wall)) throw new Error("Watch admission refused.");
    const source = await deps.readSource("auth", config.revision);
    if (source.revision !== config.revision || source.category !== "auth" || source.targetFile !== TARGET.auth || source.hash !== sha256(source.source)) throw new Error("Watch revision binding failed.");
    let liveWatch: WatchBinding | undefined;
    let liveUnavailable = false;
    if (config.provider === "live") {
      const scheduled = schedule(config, 0).find(task => task.campaign?.mode === "live");
      if (!scheduled?.campaignId || !scheduled.campaign) throw new Error("Live watch campaign missing.");
      const owner = { watchId: id, campaignId: scheduled.campaignId, budget: config.budget };
      try {
        await bindLiveWatch(owner, partitions(scheduled.campaign).map(partition => repairId(partition.id)));
        liveWatch = owner;
      } catch { liveUnavailable = true; }
    }
    const claim = await store.saveIf(id, record => {
      const at = clock.now();
      if (fresh) {
        if (record) throw new Error("Watch already exists; inspect or resume by ID.");
        const plan = schedule(config, at);
        return encode(id, { config, start: at, last: at, finish: null, owner: process.pid, owners: 1, ownershipStarted: at, longestObservedMs: 0,
          holdLive: false, open: null, intervals: [], events: [{ at, event: "watch-started" }], quality: null,
          schedule: plan, tasks: plan.map(task => ({ id: task.id, status: "pending", attempts: 0, notBefore: task.due, first: null, ended: null, reason: null, receipt: null })) });
      }
      if (!record) throw new Error("Unknown Night Watch ID.");
      const state = decode(id, record);
      if (state.finish !== null || state.owners >= 32) throw new Error("Watch is finished or ownership budget is exhausted.");
      if (state.owner !== null && ownerAlive(state.owner)) throw new Error("Watch already has a live owner.");
      if (at < state.last) throw new Error("Wall clock moved backwards; inspect before retrying.");
      const wasOrphaned = state.owner !== null;
      const active = state.tasks.find(task => task.status === "running");
      if (state.open) state.intervals.push({ ...state.open, end: state.last });
      if (state.last < at) state.intervals.push({ start: state.last, end: at, kind: "unobserved",
        task: active?.id ?? state.tasks.find(task => !terminal(task.status))!.id, reason: wasOrphaned ? "owner-lost" : "between-owners" });
      if (active) {
        active.status = "interrupted";
        active.reason = "owner-lost";
        active.notBefore = Math.max(active.notBefore, state.last + backoffMs(active.attempts));
      }
      state.holdLive ||= wasOrphaned && active?.id === "repair-and-verify" && config.provider === "live";
      state.longestObservedMs = Math.max(state.longestObservedMs, state.last - state.ownershipStarted);
      state.open = null;
      state.events.push({ at, event: "owner-recovered", reason: wasOrphaned ? "previous-owner-no-longer-live" : "explicit-resume", ...(active ? { task: active.id } : {}) });
      return encode(id, { ...state, last: at, owner: process.pid, owners: state.owners + 1, ownershipStarted: at }, record);
    });
    if (!claim) throw new Error("Watch ownership could not be persisted.");
    let saved = decode(id, claim);
    const ownerEpoch = saved.owners;
    const plan = saved.schedule;
    const persistLog = async () => { try { await runtimeLog(id, saved); } catch { /* The transactional ledger still retains every event. */ } };
    const update = async (change: (state: State, at: number) => void, log = true) => {
      const record = await store.saveIf(id, current => {
        if (!current) throw new Error("Watch ledger disappeared.");
        const state = decode(id, current);
        if (state.owner !== process.pid || state.owners !== ownerEpoch) throw new Error("Watch ownership lost.");
        const at = clock.now();
        if (at < state.last) throw new Error("Wall clock moved backwards.");
        change(state, at);
        state.last = at;
        return encode(id, state, current);
      });
      if (!record) throw new Error("Watch ledger update failed.");
      saved = decode(id, record);
      if (log) await persistLog();
    };
    const endInterval = (state: State, at: number) => {
      if (state.open) { state.intervals.push({ ...state.open, end: at }); state.open = null; }
    };
    const pause = async () => update((state, at) => {
      endInterval(state, at);
      const active = state.tasks.find(task => task.status === "running");
      if (active) { active.status = "interrupted"; active.reason = "service-stopped"; }
      if (active) state.events.push({ at, event: "task-interrupted", task: active.id, reason: "service-stopped" });
      state.events.push({ at, event: "watch-paused" });
      state.owner = null;
      state.longestObservedMs = Math.max(state.longestObservedMs, at - state.ownershipStarted);
    });
    async function runCalendar(index: number) {
      const scheduled = plan[index];
      const mission = calendarMission(config!.revision, id);
      let evidence: CalendarReceipt | null = null;
      let stop: string | null = null;
      try { evidence = await readCalendar(mission); }
      catch { stop = "calendar-checkpoint-unavailable"; }
      const finish = async (reason: string | null, status: "completed" | "blocked" | "waiting") => update((state, at) => {
        endInterval(state, at);
        const task = state.tasks[index];
        task.status = status; task.reason = reason;
        task.ended = status === "waiting" ? null : at;
        if (status === "waiting") task.notBefore = Math.min(scheduled.deadline, at + 60_000);
        if (evidence) task.calendar = evidence;
        state.events.push({ at, task: scheduled.id, event: status === "waiting" ? "retry-scheduled" : status === "blocked" ? "task-stopped" : "child-reconciled",
          ...(reason ? { reason } : {}), checkpoint: evidence?.id ?? null, verification: evidence?.correction?.verdict ?? "not-verified" });
      });
      if (evidence?.status === "reviewed") return finish("reconciled-calendar-review", "completed");
      if (evidence?.status === "held") return finish("calendar-turn-held-no-replay", "blocked");
      if (stop || clock.now() >= scheduled.deadline || !calendarGuard) {
        return finish(stop ?? (clock.now() >= scheduled.deadline ? "deadline-missed" : "calendar-guard-unavailable"), "blocked");
      }
      await update((state, at) => {
        const task = state.tasks[index];
        task.status = "running"; task.first ??= at;
        state.open = { kind: "active", task: scheduled.id, start: at, reason: "investigation" };
        state.events.push({ at, task: scheduled.id, event: "task-started", checkpoint: evidence?.id ?? null });
      });
      // Recheck admission after the parent commit. The child owns the two-reservation budget.
      if (signal?.aborted || clock.now() >= scheduled.deadline) return finish(signal?.aborted ? "watch-stopping" : "deadline-missed", signal?.aborted ? "waiting" : "blocked");
      let dispatched = false;
      try { dispatched = (await advanceCalendar(mission, calendarGuard, evidence, config!.mode === "rehearsal",
        () => !signal?.aborted && clock.now() < scheduled.deadline)) !== null; }
      catch { stop = "calendar-turn-unavailable"; }
      if (dispatched) await afterChild?.(scheduled.id);
      try { evidence = await readCalendar(mission); }
      catch { return finish("calendar-checkpoint-unavailable", "blocked"); }
      if (evidence?.status === "held") return finish("calendar-turn-held-no-replay", "blocked");
      if (evidence?.status === "reviewed") return finish(null, "completed");
      if (stop) return finish(stop, "blocked");
      if (!dispatched) return finish("calendar-guard-deferred", "waiting");
      if (evidence?.status !== "at-handoff") return finish("calendar-checkpoint-unavailable", "blocked");
      await update((state, at) => {
        endInterval(state, at);
        Object.assign(state.tasks[index], { status: "interrupted", reason: "calendar-handoff", calendar: evidence });
        state.events.push({ at, task: scheduled.id, event: "calendar-handoff", checkpoint: evidence.id });
      });
    }
    await persistLog();
    try {
      for (;;) {
        if (signal?.aborted) { await pause(); break; }
        const index = saved.tasks.findIndex(task => !terminal(task.status));
        if (index === -1) {
          await update((state, at) => {
            state.owner = null; state.finish = at;
            state.longestObservedMs = Math.max(state.longestObservedMs, at - state.ownershipStarted);
            state.events.push({ at, event: "watch-finished", reason: state.tasks.every(task => task.status === "completed") ? "planned-work-finished" : "planned-work-finished-with-gaps" });
          });
          break;
        }
        const scheduled = plan[index], current = saved.tasks[index];
        const due = Math.max(scheduled.due, current.notBefore);
        if (clock.now() < due) {
          await update((state, at) => {
            state.tasks[index].status = "waiting";
            state.open = { kind: "waiting", task: scheduled.id, start: at, reason: due > scheduled.due ? "backoff" : "scheduled" };
            state.events.push({ at, event: "waiting", task: scheduled.id, reason: state.open.reason });
          });
          try { await clock.wait(Math.max(0, due - clock.now()), signal); }
          catch (error) { if (!signal?.aborted) throw error; }
          await update((state, at) => { endInterval(state, at); });
          continue;
        }
        if (scheduled.id === "calendar-3b") { await runCalendar(index); continue; }
        const expired = clock.now() >= scheduled.deadline && scheduled.id !== "morning-dossier";
        let prior = null;
        let error: string | null = null;
        try { prior = await existingCampaign(scheduled); } catch { error = "campaign-state-unavailable"; }
        const reused = prior?.status === "completed";
        const blocked = error || (reused ? null : expired ? "deadline-missed" : current.attempts >= RETRIES ? "retry-budget-exhausted" :
          scheduled.campaign?.mode !== undefined && scheduled.campaign.mode !== "offline" && (saved.holdLive || liveUnavailable || deps.provider?.mode !== config.provider) ?
          (saved.holdLive ? "provider-termination-unconfirmed" : "provider-authorization-unavailable") : null);
        if (blocked) {
          let partial: Task["receipt"] = null;
          try { if (prior) partial = await receipt(scheduled, prior); } catch { /* Treat corrupted evidence as unavailable, never as completed coverage. */ }
          await update((state, at) => {
            Object.assign(state.tasks[index], { status: blocked === "retry-budget-exhausted" ? "failed" : "blocked", reason: blocked, ended: at, receipt: partial });
            state.events.push({ at, event: "task-stopped", task: scheduled.id, reason: blocked });
          });
          continue;
        }
        await update((state, at) => {
          const task = state.tasks[index];
          task.status = "running"; task.first ??= at;
          if (!reused) task.attempts++;
          state.open = { kind: "active", task: scheduled.id, start: at, reason: "investigation" };
          state.events.push({ at, event: reused ? "child-reconciled" : "task-started", task: scheduled.id,
            attempt: task.attempts, checkpoint: prior?.checkpoint?.id ?? null });
        });
        let result: Task["receipt"] = null;
        let quality: State["quality"] = null;
        let failure: string | null = null;
        let childCompleted = false;
        try {
          if (scheduled.campaign) {
            if (prior?.status === "running") failure = "campaign-has-live-owner";
            else {
              const child = reused ? prior! : await invokeCampaign(scheduled, deps, prior, async () => update((state, at) => {
                state.holdLive = true;
                state.events.push({ at, event: "provider-held", task: scheduled.id, reason: "provider-termination-unconfirmed" });
              }), signal, liveWatch && { ...liveWatch, epoch: ownerEpoch });
              result = await receipt(scheduled, child);
              childCompleted = child.status === "completed";
              if (!childCompleted) failure = child.status === "interrupted" ? "child-interrupted" : "child-failed";
            }
          } else if (scheduled.id === "quality-review") quality = await qualityForRevision(config.revision);
          else project(id, saved); // Read/check the dossier projection before sealing the watch.
        } catch { failure = "investigation-unavailable"; }
        if (childCompleted) await afterChild?.(scheduled.id);
        await update((state, at) => {
          endInterval(state, at);
          const task = state.tasks[index];
          if (result) task.receipt = result;
          if (quality) state.quality = quality;
          if (!failure) {
            task.status = "completed"; task.ended = at; task.reason = reused ? "reconciled-existing-campaign" : at > scheduled.deadline ? "finished-after-deadline" : null;
          } else if (task.attempts >= RETRIES || reused) {
            task.status = "failed"; task.ended = at; task.reason = reused ? failure : "retry-budget-exhausted";
          } else {
            task.status = "interrupted"; task.reason = failure; task.notBefore = Math.max(scheduled.due, at + backoffMs(task.attempts));
          }
          state.events.push({ at, task: task.id, event: task.status === "interrupted" ? "retry-scheduled" : "task-finished",
            attempt: task.attempts, ...(task.reason ? { reason: task.reason } : {}), checkpoint: result?.checkpoint?.id ?? null,
            ...(result ? { scenarios: result.coverage.uniqueScenarios, reproductions: new Set(result.reproductions.map(row => row.semanticId)).size,
              providerReserved: result.provider.reserved, verification: result.verification?.report.verdict ?? "not-verified" } : {}),
            ...(quality ? { quality: quality.status } : {}) });
        });
      }
    } catch {
      if (saved.owner === process.pid) await pause();
    }
    return project(id, saved);
  } finally { store.close(); }
}
