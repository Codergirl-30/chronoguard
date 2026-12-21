import { campaignId, normalize, type CampaignConfig } from "../campaign/plan.js";
import { fingerprint } from "../orchestration/job.js";
import { validRevision } from "../repair/source.js";

const MINUTE = 60_000;
export const OVERNIGHT_MS = 375 * MINUTE;
export interface Config { revision: string; label: string; mode: "rehearsal" | "overnight"; provider: CampaignConfig["mode"]; budget: number; local3b?: true }
export const TASKS = ["baseline", "billing-boundaries", "leap-and-year-transition", "dst-and-timezones", "auth-expiry", "additional-scenarios", "repair-and-verify", "quality-review", "morning-dossier"] as const;
export type TaskId = typeof TASKS[number] | "calendar-3b";
const windows = [
  ["2027-01-01", "2027-12-31", "2027-06-15"],
  ["2025-01-25", "2025-03-02", "2025-01-31"],
  ["2023-12-27", "2024-03-02", "2024-02-29"],
  ["2026-03-01", "2026-11-06", "2026-10-25"],
  ["2030-06-10", "2030-06-30", "2030-06-15"],
  ["2032-08-25", "2032-10-27", "2032-09-30"],
  ["2028-01-01", "2028-12-31", "2028-02-29"]
] as const;
const descriptions = [
  "Baseline annual sweep across the supported synthetic contracts and default zones.",
  "Common-year January month-end renewal and February transition; generator controls are retained.",
  "December to January rollover and February 29 in a leap year; generator controls are retained.",
  "Spring and autumn offset transitions and UTC/Asia-Kolkata controls, alongside the default contracts.",
  "June expiry triplets (before, at and after expiry), with billing and scheduler controls.",
  "New dates across late-summer month ends and an autumn offset transition.",
  "Distinct annual sweep followed by authorizable repair proposals and restricted authentication verification.",
  "Review locally imported repository quality evidence for the exact revision.",
  "Consolidate semantic evidence, recovery records and outstanding review items."
] as const;
const offsets = [0, 50, 105, 165, 220, 280, 335, 365, 375];
export function checked(config: Config): Config {
  const { revision, label, mode, provider, budget } = config;
  if (typeof revision !== "string" || !validRevision(revision) || typeof label !== "string" || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(label) ||
      (mode !== "rehearsal" && mode !== "overnight") || !["offline", "mock", "live"].includes(provider) ||
      (provider === "live" && mode === "rehearsal") || !Number.isInteger(budget) || (provider === "offline" ? budget !== 0 : budget < 1 || budget > 6)) {
    throw new Error("Invalid Night Watch configuration.");
  }
  if (config.local3b !== undefined && (config.local3b !== true || provider !== "offline")) throw new Error("3B requires an offline watch.");
  return { revision, label, mode, provider, budget, ...(config.local3b ? { local3b: true as const } : {}) };
}
export const watchId = (config: Config) => fingerprint("night-watch-v1", checked(config));
export interface Scheduled { id: TaskId; description: string; due: number; deadline: number; campaign: CampaignConfig | null; campaignId: string | null }
export function schedule(config: Config, started: number): Scheduled[] {
  const tasks: Scheduled[] = TASKS.map((id, index) => {
    const window = windows[index];
    const provider = id === "repair-and-verify" ? config.provider : "offline";
    const campaign = window ? normalize({ revision: config.revision, scope: watchId(config), mode: provider,
      requestBudget: provider === "offline" ? 0 : config.budget, firstYear: Number(window[0].slice(0, 4)), years: 1, seed: 42,
      limit: config.mode === "rehearsal" ? 36 : 1000, window: { from: window[0], to: window[1], referenceDate: window[2] } }) : null;
    return { id, description: descriptions[index], due: started + (config.mode === "overnight" ? offsets[index] * MINUTE : index * 1000),
      deadline: started + (config.mode === "overnight" ? (id === "morning-dossier" ? 395 : offsets[index + 1]) * MINUTE : 180_000 + index * 1000),
      campaign, campaignId: campaign ? campaignId(campaign) : null };
  });
  if (config.local3b) {
    const due = started + (config.mode === "overnight" ? 80 * MINUTE : 1500);
    const deadline = config.mode === "overnight" ? tasks[2].due : due + 180_000;
    if (config.mode === "overnight") tasks[1].deadline = due;
    tasks.splice(2, 0, { id: "calendar-3b", description: "Investigate UTC month overflow with local 3B and independently check its proposed rule.",
      due, deadline, campaign: null, campaignId: null });
  }
  return tasks;
}
