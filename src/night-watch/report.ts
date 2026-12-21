import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { snapshot } from "../dashboard/snapshot.js";
import { RUNTIME_DIRECTORY, ownerAlive } from "../orchestration/store.js";
import { checkedPath, REPO_ROOT } from "../repair/native.js";
import { compareCodeUnits } from "../temporal/order.js";
import { OVERNIGHT_MS } from "./plan.js";
import { decode, iso, type State } from "./store.js";

export function project(id: string, state: State) {
  const plan = state.schedule;
  const sightings = new Map<string, NonNullable<State["tasks"][number]["receipt"]>["reproductions"][number]>();
  const scenarios = new Set<string>();
  for (const task of state.tasks) {
    for (const scenario of task.receipt?.scenarios ?? []) scenarios.add(scenario);
    for (const row of task.receipt?.reproductions ?? []) if (!sightings.has(row.semanticId)) sightings.set(row.semanticId, row);
  }
  const rows = [...sightings.values()];
  const durations = { active: 0, waiting: 0, unobserved: 0 };
  for (const interval of state.intervals) durations[interval.kind] += interval.end - interval.start;
  const observed = Math.max(state.longestObservedMs, state.last - state.ownershipStarted);
  const provider = state.tasks.find(task => task.id === "repair-and-verify")?.receipt?.provider;
  const allCompleted = state.tasks.every(task => task.status === "completed");
  return { schemaVersion: 1, watchId: id, revision: state.config.revision, mode: state.config.mode,
    status: state.finish === null ? (state.owner !== null && ownerAlive(state.owner) ? "running" : "interrupted") : allCompleted ? "completed" : "completed-with-gaps",
    startedAt: iso(state.start), lastRecordedAt: iso(state.last), finishedAt: state.finish === null ? null : iso(state.finish), elapsedMs: state.last - state.start,
    longestObservedSessionMs: observed, owners: state.owners, durationsMs: { ...durations,
      coordination: Math.max(0, state.last - state.start - durations.active - durations.waiting - durations.unobserved) },
    scheduledTargetMs: state.config.mode === "overnight" ? OVERNIGHT_MS : null,
    qualifyingEnduranceClaim: false, enduranceNote: state.config.mode === "rehearsal" ? "Rehearsals never qualify." :
      "Scheduled waiting is reported separately. Organizer acceptance and unattended qualification are not asserted.",
    investigations: state.tasks.map(({ receipt, id: task, status, attempts, reason, first, ended }, index) => ({ id: task, status, attempts, reason,
      description: plan[index].description, scheduledAt: iso(plan[index].due), deadline: iso(plan[index].deadline),
      nextEligibleAt: iso(state.tasks[index].notBefore), startedAt: first === null ? null : iso(first), completedAt: ended === null ? null : iso(ended),
      campaignId: plan[index].campaignId, window: plan[index].campaign?.window ?? null, coverage: receipt?.coverage ?? null, checkpoint: receipt?.checkpoint ?? null,
      detection: receipt?.detection ?? [], childRecovery: receipt?.recovery ?? [], reconciled: receipt?.reconciled ?? [] })),
    coverage: { uniqueScenarios: scenarios.size, uniqueReproductions: rows.length, categories: [...new Set(rows.map(row => row.category))].sort(compareCodeUnits),
      reproductionReferences: rows },
    repairs: state.tasks.flatMap(task => task.receipt?.repairs ?? []).filter(row => row.proposalStatus !== "offline"),
    verification: state.tasks.find(task => task.receipt?.verification)?.receipt?.verification ?? null,
    provider: { mode: state.config.provider, budget: state.config.budget, recordedReservations: provider?.reserved ?? 0,
      accountingComplete: state.tasks.find(task => task.id === "repair-and-verify")?.status === "completed" || state.config.provider === "offline",
      heldAfterUnconfirmedExit: state.holdLive, attempts: provider?.attempts ?? [], exactlyOnce: false },
    ...(state.config.local3b ? { calendarMission: state.tasks.find(task => task.id === "calendar-3b")?.calendar ?? null } : {}),
    qualityEvidence: { sonarQube: state.quality ?? { status: "unavailable" as const, reason: "not-imported" as const } },
    intervals: state.intervals.map(row => ({ ...row, start: iso(row.start), end: iso(row.end), durationMs: row.end - row.start })),
    recovery: state.events.filter(row => ["owner-recovered", "retry-scheduled", "child-reconciled", "task-interrupted"].includes(row.event)).map(({ at, ...row }) => ({ ...row, at: iso(at) })),
    humanReview: ["Review proposals before any application; none were applied or executed.",
      "Campaign billing and scheduling proposals do not have independent verification. The separate calendar mission uses its own oracle. SonarQube evidence describes repository source only.",
      ...(state.config.provider === "offline" ? ["No live provider authorization; repair generation was not attempted."] : []),
      ...(provider && provider.budget > 0 && provider.remaining === 0 ? ["The persisted provider reservation budget is exhausted."] : []),
      ...(state.holdLive ? ["New provider work was blocked because prior process termination could not be confirmed."] : []),
      ...state.tasks.filter(task => task.status === "failed" || task.status === "blocked").map(task => `${task.id}: ${task.reason}`)] };
}

export async function inspectWatch(id: string) { return project(id, decode(id, await snapshot(id))); }

function jsonLines(id: string, state: State) {
  const events = state.events.map(({ at, ...event }) => ({ ...event, at: iso(at), watchId: id }));
  const supplemental = state.tasks.flatMap(task => [
    ...(task.receipt?.provider.attempts ?? []).map(row => ({ event: "provider-reservation", at: row.at, task: task.id, watchId: id,
      repairId: row.repairId, category: row.category, proposalId: row.proposalId, slot: row.slot, observedResult: row.result })),
    ...(task.receipt?.recovery ?? []).map(row => ({ event: "campaign-recovery", at: row.at, task: task.id, watchId: id,
      run: row.run, reason: row.reason, checkpoint: row.checkpoint }))
  ]);
  const intervals = state.intervals.map(row => ({ event: "interval", at: iso(row.end), task: row.task, watchId: id,
    kind: row.kind, reason: row.reason, startedAt: iso(row.start), endedAt: iso(row.end), durationMs: row.end - row.start }));
  const review = state.finish === null ? [] : project(id, state).humanReview.map(note => ({ event: "human-review-required", at: iso(state.finish!), watchId: id, note }));
  return [...events, ...supplemental, ...intervals, ...review].sort((a, b) => a.at.localeCompare(b.at)).map(event => JSON.stringify(event)).join("\n") + "\n";
}

/** The ledger is authoritative; this is a replaceable materialization of committed events. */
export async function runtimeLog(id: string, state: State) {
  const target = join(RUNTIME_DIRECTORY, `night-watch-${id}.jsonl`);
  const temporary = join(RUNTIME_DIRECTORY, `night-watch-${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, jsonLines(id, state), { mode: 0o600, flag: "wx" });
    await rename(temporary, target);
  } finally { await rm(temporary, { force: true }); }
}

export async function exportWatch(id: string, directory = join(REPO_ROOT, "runs")) {
  const state = decode(id, await snapshot(id));
  if (state.owner !== null && ownerAlive(state.owner)) throw new Error("Stop the watch before exporting.");
  await mkdir(directory, { mode: 0o700, recursive: true });
  if (!(await checkedPath(directory)).isDirectory()) throw new Error("Unsafe export directory.");
  const target = join(directory, `night-watch-${id}`);
  await mkdir(target, { mode: 0o700 });
  await writeFile(join(target, "events.jsonl"), jsonLines(id, state), { flag: "wx", mode: 0o600 });
  await writeFile(join(target, "morning-dossier.json"), JSON.stringify(project(id, state), null, 2) + "\n", { flag: "wx", mode: 0o600 });
  return { directory: `runs/night-watch-${id}`, files: ["events.jsonl", "morning-dossier.json"] };
}
