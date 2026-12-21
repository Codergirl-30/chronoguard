import { workflowRunRecord, type AgentWorkflow, type WorkflowRunRecord } from "@future-agi/omega-core";
import type { inspectCampaign } from "../campaign/service.js";
import { fingerprint } from "../orchestration/job.js";
import type { Assessment } from "../quality/sonar.js";
import { calendarId, type CalendarReceipt } from "./calendar.js";
import { checked, schedule, watchId, type Config, type Scheduled, type TaskId } from "./plan.js";

export type Status = "pending" | "waiting" | "running" | "completed" | "failed" | "blocked" | "interrupted";
export type Campaign = Awaited<ReturnType<typeof inspectCampaign>>;
export interface Receipt {
  checkpoint: Campaign["checkpoint"]; coverage: Omit<Campaign["coverage"], "reproductions">;
  scenarios: string[]; reproductions: { semanticId: string; category: string; fingerprint: string; detectionId: string }[];
  repairs: Campaign["repairs"]; verification: Campaign["verification"]; provider: Campaign["provider"];
  detection: { id: string; checkpoint: string; attempts: number }[];
  recovery: Campaign["recovery"]; reconciled: Campaign["reconciled"];
}
export interface Task { id: TaskId; status: Status; attempts: number; notBefore: number; first: number | null; ended: number | null;
  reason: string | null; receipt: Receipt | null; calendar?: CalendarReceipt }
export interface Interval { kind: "active" | "waiting" | "unobserved"; task: TaskId; start: number; end: number; reason: "scheduled" | "backoff" | "investigation" | "owner-lost" | "between-owners" }
export interface Event { at: number; event: string; task?: TaskId; reason?: string; attempt?: number; checkpoint?: string | null;
  scenarios?: number; reproductions?: number; providerReserved?: number; verification?: string; quality?: string }
export interface State { config: Config; start: number; finish: number | null; last: number; owner: number | null; owners: number;
  ownershipStarted: number; longestObservedMs: number; holdLive: boolean; schedule: Scheduled[]; tasks: Task[];
  open: Omit<Interval, "end"> | null; intervals: Interval[]; events: Event[]; quality: Assessment | null }
const graph: AgentWorkflow = { id: "chronoguard-watch-schedule", name: "Night Watch schedule ledger (not an executed workflow)",
  nodes: [{ id: "ledger", kind: "output" }], entryNodeIds: ["ledger"], outputNodeId: "ledger", edges: [] };
export const RETRIES = 3;
export const iso = (at: number) => new Date(at).toISOString();
export const terminal = (status: Status) => status === "completed" || status === "failed" || status === "blocked";
export function decode(id: string, record: WorkflowRunRecord): State {
  try {
    const state = record.metadata?.state as unknown as State;
    const config = checked(state.config);
    const tasks = schedule(config, state.start);
    if (record.id !== id || record.run.id !== id || record.workflowId !== graph.id || record.run.checkpoints.length ||
        record.metadata?.checksum !== fingerprint("night-watch-ledger", { id, state }) || watchId(config) !== id ||
        record.startedAt !== iso(state.start) || !Number.isInteger(state.owners) || state.owners < 1 || state.owners > 32 ||
        (state.owner !== null && (!Number.isInteger(state.owner) || state.owner < 1 || state.owner > 0x7fff_ffff)) ||
        !Number.isSafeInteger(state.last) || state.last < state.start || state.ownershipStarted < state.start || state.ownershipStarted > state.last ||
        (state.finish !== null && (state.owner !== null || state.finish !== state.last || !state.tasks.every(task => terminal(task.status)))) ||
        fingerprint("night-watch-schedule", state.schedule) !== fingerprint("night-watch-schedule", tasks) ||
        state.tasks.length !== tasks.length || state.tasks.some((task, i) => task.id !== tasks[i].id || !["pending", "waiting", "running", "completed", "failed", "blocked", "interrupted"].includes(task.status) ||
          !Number.isInteger(task.attempts) || task.attempts < 0 || task.attempts > RETRIES || task.notBefore < tasks[i].due ||
          (task.receipt !== null && !tasks[i].campaignId) ||
          (task.calendar !== undefined && (task.id !== "calendar-3b" || task.calendar.id !== calendarId(config.revision, id))) || (terminal(task.status) !== (task.ended !== null))) ||
        state.intervals.some((item, index) => !(item.start >= state.start && item.end >= item.start && item.end <= state.last &&
          (index === 0 || state.intervals[index - 1].end <= item.start))) || state.events.some((item, index) => item.at < state.start || item.at > state.last ||
          (index > 0 && state.events[index - 1].at > item.at)) ||
        (state.open && (state.owner === null || state.open.start > state.last || !tasks.some(task => task.id === state.open?.task)))) throw new Error();
    return state;
  } catch { throw new Error("Damaged Night Watch ledger; execution refused."); }
}
export function encode(id: string, state: State, previous?: WorkflowRunRecord) {
  const metadata = JSON.parse(JSON.stringify({ state, checksum: fingerprint("night-watch-ledger", { id, state }) }));
  const record = workflowRunRecord({ workflow: graph, input: { input: { watchId: id } }, metadata,
    ...(previous ? { createdAt: previous.createdAt } : {}), run: { id, workflowId: graph.id, traceId: id,
      startedAt: iso(state.start), endedAt: iso(state.last), status: state.finish === null ? "waiting" : "succeeded",
      steps: [], checkpoints: [], supersteps: 0, output: state.finish === null ? null : { watchId: id } } });
  decode(id, record);
  return record;
}
