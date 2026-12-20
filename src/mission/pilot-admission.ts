import { validRevision } from "../repair/source.js";

export const HISTORICAL_PILOT_REVISION = "ad1d208d38d814da9b1add2e07b4bfcfa4ab37d0";

/** This revision of the CLI requires an explicitly approved, separate diagnostic ledger. */
export function approvedDiagnosticRevision(revision: string, approved: string | undefined): boolean {
  return revision !== HISTORICAL_PILOT_REVISION && validRevision(revision) && revision === approved;
}
