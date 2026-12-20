import { workflowRunRecord, type AgentWorkflow, type WorkflowRunRecord } from "@future-agi/omega-core";
import { fingerprint } from "../orchestration/job.js";
import { openJobStore, RUNTIME_DIRECTORY } from "../orchestration/store.js";
import { readdir } from "node:fs/promises";
import type { ModelResponse } from "./service.js";

const id = fingerprint("live-admission-v1", {});
const graph: AgentWorkflow = { id: "chronoguard-live-admission", name: "Live provider admission", entryNodeIds: ["ledger"], outputNodeId: "ledger",
  nodes: [{ id: "ledger", kind: "output" }], edges: [] };
const key = /^[a-f0-9]{64}$/;
export interface WatchBinding { watchId: string; campaignId: string; budget: number }
export interface LiveWatchOwner extends WatchBinding { epoch: number }
export interface LiveOwner { campaignId: string | null; watch?: LiveWatchOwner }
interface RepairBinding { repairId: string; campaignId: string | null; watchId: string | null }
interface State { watches: WatchBinding[]; repairs: RepairBinding[]; flight: { repairId: string; sequence: number } | null; sequence: number; legacyHold: boolean }
export type LiveTicket = object;
const tickets = new WeakSet<LiveTicket>();

/** The native adapter accepts only a single-use ticket issued after the committed reservation. */
export function consumeLiveTicket(ticket: LiveTicket | undefined): boolean {
  return !!ticket && tickets.delete(ticket);
}

function read(record: WorkflowRunRecord): State {
  const state = record.metadata?.state as unknown as State;
  const validWatch = (row: WatchBinding) => key.test(row.watchId) && key.test(row.campaignId) && Number.isInteger(row.budget) && row.budget >= 1 && row.budget <= 6;
  if (record.id !== id || record.workflowId !== graph.id || record.metadata?.version !== 1 || !state ||
      fingerprint("live-admission-state", state) !== record.metadata.checksum || !Array.isArray(state.watches) || !Array.isArray(state.repairs) ||
      typeof state.legacyHold !== "boolean" || !state.watches.every(validWatch) || new Set(state.watches.map(row => row.campaignId)).size !== state.watches.length ||
      !state.repairs.every(row => key.test(row.repairId) && (row.campaignId === null || key.test(row.campaignId)) &&
        (row.watchId === null || state.watches.some(w => w.watchId === row.watchId && w.campaignId === row.campaignId))) ||
      new Set(state.repairs.map(row => row.repairId)).size !== state.repairs.length || !Number.isSafeInteger(state.sequence) || state.sequence < 0 ||
      (state.flight !== null && (state.flight.sequence !== state.sequence || !state.repairs.some(row => row.repairId === state.flight?.repairId)))) {
    throw new Error("Live admission state is damaged.");
  }
  return state;
}

// A prior direct-spawn attempt (including an old mock, which cannot always be distinguished)
// has no tree proof. A legacy live watch also has no shared ownership binding.
async function legacyRisk() {
  for (const file of await readdir(RUNTIME_DIRECTORY)) {
    const candidate = /^([a-f0-9]{64})\.sqlite$/.exec(file)?.[1];
    if (!candidate || candidate === id) continue;
    const store = await openJobStore(candidate, false);
    try {
      const record = await store.get(candidate);
      if (record?.workflowId === "chronoguard-durable-repair-proposals") {
        const attempts = record.metadata?.state as { attempts?: Record<string, unknown[]> } | undefined;
        if (!attempts?.attempts || Object.values(attempts.attempts).some(rows => !Array.isArray(rows) || rows.length > 0)) return true;
      }
      if (record?.workflowId === "chronoguard-watch-schedule") {
        const state = record.metadata?.state as { config?: { provider?: string } } | undefined;
        if (!state?.config?.provider || state.config.provider === "live") return true;
      }
    } finally { store.close(); }
  }
  return false;
}

async function update<T>(action: (state: State) => T): Promise<T> {
  const store = await openJobStore(id, true);
  let result!: T;
  try {
    const legacyHold = (await store.get(id)) ? true : await legacyRisk();
    const written = await store.saveIf(id, previous => {
      const state: State = previous ? read(previous) : { watches: [], repairs: [], flight: null, sequence: 0, legacyHold };
      result = action(state);
      const now = new Date().toISOString();
      return workflowRunRecord({ workflow: graph, input: { input: {} }, ...(previous ? { createdAt: previous.createdAt } : {}),
        metadata: JSON.parse(JSON.stringify({ version: 1, state, checksum: fingerprint("live-admission-state", state) })),
        run: { id, traceId: id, workflowId: graph.id, startedAt: previous?.startedAt ?? now, endedAt: now,
          status: "waiting", supersteps: 0, output: null, steps: [], checkpoints: [] } });
    });
    if (!written) throw new Error("Live admission could not be committed.");
    return result;
  } finally { store.close(); }
}

const same = (a: WatchBinding | undefined, b: WatchBinding | undefined) =>
  a?.watchId === b?.watchId && a?.campaignId === b?.campaignId && a?.budget === b?.budget;

async function assertWatchOwns(watch?: LiveWatchOwner) {
  if (!watch) return;
  const { decode } = await import("../night-watch/store.js");
  const store = await openJobStore(watch.watchId, false);
  try {
    const record = await store.get(watch.watchId);
    if (!record) throw new Error("Night Watch ledger missing.");
    const state = decode(watch.watchId, record);
    const task = state.tasks.find(row => row.id === "repair-and-verify");
    const planned = state.schedule.find(row => row.id === task?.id);
    if (state.owner !== process.pid || state.owners !== watch.epoch || state.holdLive || state.config.provider !== "live" ||
        state.config.budget !== watch.budget || task?.status !== "running" || planned?.campaignId !== watch.campaignId) {
      throw new Error("Night Watch live ownership is not active.");
    }
  } finally { store.close(); }
}

function bindRepair(state: State, repairId: string, owner: { campaignId: string | null; watch?: WatchBinding }) {
  const watch = state.watches.find(row => row.campaignId === owner.campaignId);
  if (!same(watch, owner.watch)) throw new Error("Live repair requires its recorded Night Watch owner.");
  const watchId = watch?.watchId ?? null;
  const prior = state.repairs.find(row => row.repairId === repairId);
  if (prior && (prior.campaignId !== owner.campaignId || prior.watchId !== watchId)) throw new Error("Live repair is owned by another workflow.");
  if (!prior) state.repairs.push({ repairId, campaignId: owner.campaignId, watchId });
}

export function bindLiveWatch(watch: WatchBinding, repairs: readonly string[]) {
  return update(state => {
    const prior = state.watches.find(row => row.campaignId === watch.campaignId || row.watchId === watch.watchId);
    if (prior && !same(prior, watch)) throw new Error("Night Watch live binding changed.");
    if (!prior) state.watches.push(watch);
    for (const repairId of repairs) bindRepair(state, repairId, { campaignId: watch.campaignId, watch });
  });
}

export async function admitLiveCampaign(campaignId: string, scope: string | undefined, budget: number, watch?: LiveWatchOwner) {
  await assertWatchOwns(watch);
  return update(state => {
    const prior = state.watches.find(row => row.campaignId === campaignId);
    if (!same(prior, watch) || (scope !== undefined || watch) && (!watch || watch.watchId !== scope || watch.budget !== budget)) {
      throw new Error("Live campaign requires its recorded Night Watch owner and budget.");
    }
  });
}

export async function isWatchOwnedRepair(repairId: string) {
  let store;
  try { store = await openJobStore(id, false); }
  catch (error) {
    if (error instanceof Error && error.message === "Unknown job ID.") return false;
    throw error;
  }
  try {
    const record = await store.get(id);
    return !!record && read(record).repairs.some(row => row.repairId === repairId && row.watchId !== null);
  } finally { store.close(); }
}

export async function bindLiveRepair(repairId: string, owner: LiveOwner) {
  await assertWatchOwns(owner.watch);
  return update(state => bindRepair(state, repairId, owner));
}

export async function invokeAdmitted(repairId: string, owner: LiveOwner, invoke: (ticket: LiveTicket) => Promise<ModelResponse>): Promise<ModelResponse> {
  let sequence: number;
  try {
    await assertWatchOwns(owner.watch);
    sequence = await update(state => {
      bindRepair(state, repairId, owner);
      if (state.legacyHold || state.flight) throw new Error("Live provider termination is not confirmed.");
      state.flight = { repairId, sequence: ++state.sequence };
      return state.sequence;
    });
  } catch { return { ok: false, reason: "unsafe-result" }; }
  const ticket = {};
  tickets.add(ticket);
  try {
    const response = await invoke(ticket);
    if (response.termination !== "confirmed") return { ok: false, reason: "termination-unconfirmed" };
    await update(state => {
      if (state.flight?.sequence !== sequence || state.flight.repairId !== repairId) throw new Error("Live admission changed.");
      state.flight = null;
    });
    return response;
  } catch { return { ok: false, reason: "termination-unconfirmed" }; }
  finally { tickets.delete(ticket); }
}
