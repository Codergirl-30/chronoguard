import { validRevision } from "../repair/source.js";

export const HISTORICAL_PILOT_REVISION = "ad1d208d38d814da9b1add2e07b4bfcfa4ab37d0";
export const RATE_LIMITED_PILOT_REVISION = "1faaa543c93c648c87b1232541cf8945130a6c50";
const heldRevisions = new Set([HISTORICAL_PILOT_REVISION, RATE_LIMITED_PILOT_REVISION]);

/** This revision of the CLI requires an explicitly approved, separate diagnostic ledger. */
export function approvedDiagnosticRevision(revision: string, approved: string | undefined): boolean {
  return !heldRevisions.has(revision) && validRevision(revision) && revision === approved;
}
