import { backlogCases } from "../mission/temporal-backlog-evidence.js";
import { backlogRunId, inspectIsoWeek, isoWeekId, temporalFollowUpId } from "../mission/iso-week-workflow.js";
import { snapshot, Unavailable } from "./snapshot.js";

const expanded = isoWeekId("temporal-review-01", true);
const lordHowe = temporalFollowUpId(expanded);
const daily = temporalFollowUpId(lordHowe, "lord-howe-daily");
const earlier = [
  ["recurring-anchor-drift", "billing", "February renewal shifts the March anchor", expanded, "2025-01-31T00:00:00.000Z + 2 monthly periods", "Each month should use the original billing day, clamped only for the month being calculated."],
  ["expiry-elapsed-days-dst", "timezone", "Elapsed days shift expiry across daylight saving time", expanded, "New York spring grant", "Build the expiry in the target local calendar and resolve the offset there, not at the start."],
  ["expiry-utc-calendar-base", "calendar", "UTC date moves a Kolkata expiry one day early", expanded, "Kolkata monthly grant", "Use the account’s local calendar date as the starting point for adding months."],
  ["iso-nonexistent-week", "parsing", "A nonexistent ISO week rolls into the next year", expanded, "2024-W53-1", "Reject a week that reaches the first week of the next ISO year."],
  ["sub-hour-schedule-omission", "scheduling", "A half-hour clock jump hides valid scheduled runs", lordHowe, "cross sub-hour gap", "Match the valid local minutes without discarding the entire hour."],
  ["early-duplicate-daily", "scheduling", "A daily job runs early or twice across clock changes", daily, "gap target 02:15", "Emit once if a forward jump crosses the scheduled label; otherwise match the label exactly."]
] as const;

const fixtures = [
  ...earlier.map(([key, family, title, run, input, explanation]) => ({ key, family, title, run, input, explanation, shared: run === expanded })),
  ...backlogCases.map(entry => ({ key: entry.id, family: entry.family, title: entry.name, run: backlogRunId(entry.id),
    input: null, explanation: null, shared: false }))
];

export const campaignRoutes = new Map(fixtures.map(fixture => [`/campaign/${fixture.key}`, fixture]));

type Saved = Awaited<ReturnType<typeof readCampaignReceipt>>;

async function readCampaignReceipt(id: string) {
  try { return { status: "readable" as const, report: inspectIsoWeek(id, await snapshot(id)) }; }
  catch (error) { return { status: error instanceof Unavailable ? "unavailable" as const : "invalid" as const, report: null }; }
}

function projectFixture(fixture: typeof fixtures[number], saved: Saved) {
  const { key, family, title, input, explanation, shared } = fixture;
  const report = saved.report;
  const baseline = input ? report?.baseline?.result.observations.find(row => row.input === input) : undefined;
  const candidate = input ? report?.candidate?.result.observations.find(row => row.input === input) : undefined;
  const matches = !input || (baseline && candidate && baseline.expected === candidate.expected &&
    baseline.actual !== baseline.expected && candidate.actual === candidate.expected);
  const status = report ? report.verdict === "verified" && !matches ? "not-established" : report.verdict : saved.status;
  return { key, family, title, input, explanation, shared, status, baseline, candidate };
}

export async function readCampaign() {
  const runs = new Map<string, Promise<Saved>>();
  const cases = await Promise.all(fixtures.map(async fixture => {
    let saved = runs.get(fixture.run);
    if (!saved) { saved = readCampaignReceipt(fixture.run); runs.set(fixture.run, saved); }
    const { key, family, title, shared, status } = projectFixture(fixture, await saved);
    return { key, family, title, shared, status };
  }));
  return { mode: "campaign" as const, total: cases.length, verified: cases.filter(entry => entry.status === "verified").length, cases };
}

export async function readCampaignFixture(fixture: typeof fixtures[number]) {
  const saved = await readCampaignReceipt(fixture.run);
  return { mode: "campaign-fixture" as const, fixture: projectFixture(fixture, saved), report: saved.report };
}
