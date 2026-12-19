import type { Clock } from "../temporal/clock.js";
import type { DemoSession } from "./types.js";

/** Demo only. A synthetic session is intended to be invalid at and after expiresAt. */
export function isSessionActive(session: DemoSession, clock: Clock): boolean {
  // Seeded bug: the inclusive comparison still accepts the exact expiry instant.
  return clock.now().getTime() <= session.expiresAt.getTime();
}
