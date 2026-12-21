import { freemem } from "node:os";
import { MissingSnapshot, snapshot } from "../dashboard/snapshot.js";
import { inspectMission, missionKey, runMission, type Mission } from "../mission/service.js";
import { ollamaProvider, SMALL_LOCAL_MODEL } from "../mission/ollama.js";

export const calendarMission = (revision: string, watchId: string): Mission => ({ revision, watchId, mode: "local-3b" });
export const calendarId = (revision: string, watchId: string) => missionKey(calendarMission(revision, watchId));

/** Supplied by the trusted CLI launcher, never by persisted data. A production launcher must
 * verify the pinned local model and own the cloud-disabled daemon and runtime memory stop guard.
 * Returning null defers admission before a reservation; thrown errors never authorize a replay. */
export type CalendarGuard = {
  withTurn: <T>(action: (mockTransport?: NonNullable<Parameters<typeof ollamaProvider>[0]>) => Promise<T | null>) => Promise<T | null>;
};

export async function readCalendar(mission: Mission) {
  try {
    const { id, status, reservations, reserved, investigator, reviewer, rootCause, correction } = await inspectMission(mission, snapshot);
    return { id, model: SMALL_LOCAL_MODEL, status, reservations, reserved, investigator, reviewer, rootCause, correction, applied: false as const };
  } catch (error) {
    if (error instanceof MissingSnapshot) return null;
    throw error;
  }
}
export type CalendarReceipt = NonNullable<Awaited<ReturnType<typeof readCalendar>>>;

export async function advanceCalendar(mission: Mission, guard: CalendarGuard, prior: CalendarReceipt | null,
  rehearsal: boolean, admit: () => boolean) {
  let used = false;
  return guard.withTurn(transport => {
    if (used) throw new Error("Repeated calendar admission.");
    used = true;
    if (!admit() || (!rehearsal && freemem() < 6 * 2 ** 30)) return Promise.resolve(null);
    if (rehearsal !== Boolean(transport)) throw new Error("Mock transport is required for rehearsal and forbidden overnight.");
    return runMission(mission, () => ollamaProvider(transport, SMALL_LOCAL_MODEL), !prior?.investigator);
  });
}
