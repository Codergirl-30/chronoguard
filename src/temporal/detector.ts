import { isSessionActive } from "../playground/auth.js";
import { monthlyRenewalAt } from "../playground/billing.js";
import { nextDailyRunAt } from "../playground/scheduler.js";
import { ManualClock } from "./clock.js";
import { groupFailures, recordFailure, type FailureEvidence, type FailureGroup } from "./evidence.js";
import { evaluateOracle, type OracleResult } from "./oracle.js";
import { MAX_SCENARIOS, type Outcome, type Scenario } from "./scenario.js";

export interface DetectionReport {
  readonly summary: {
    readonly totalScenarios: number;
    readonly passedScenarios: number;
    /** Assertion mismatches only. All four outcome counts are disjoint. */
    readonly failedScenarios: number;
    readonly executionErrors: number;
    readonly unsupportedScenarios: number;
  };
  readonly failureGroups: readonly FailureGroup[];
  readonly unsupported: readonly { readonly scenario: Scenario; readonly reason: string }[];
}

export function executeFixture(scenario: Scenario): Outcome {
  switch (scenario.category) {
    case "billing": return monthlyRenewalAt({ startedAt: new Date(scenario.input.startedAt) }, scenario.input.monthsFromStart).toISOString();
    case "scheduler": return nextDailyRunAt({ lastRunAt: new Date(scenario.input.lastRunAt), timeZone: scenario.timeZone }).toISOString();
    case "auth": return isSessionActive({ expiresAt: new Date(scenario.input.expiresAt) }, new ManualClock(new Date(scenario.simulatedAt)));
  }
}

function errorKind(error: unknown): string {
  // Stable across runs and does not persist raw error messages or host paths.
  if (error instanceof RangeError) return "RangeError";
  if (error instanceof TypeError) return "TypeError";
  return error instanceof Error ? "Error" : "NonError";
}

export function detectScenarios(
  scenarios: readonly Scenario[],
  execute: (scenario: Scenario) => Outcome = executeFixture
): DetectionReport {
  if (scenarios.length > MAX_SCENARIOS) throw new RangeError(`Cannot execute more than ${MAX_SCENARIOS} scenarios.`);
  const failures: FailureEvidence[] = [];
  const unsupported: DetectionReport["unsupported"][number][] = [];
  let passedScenarios = 0;
  let failedScenarios = 0;
  let executionErrors = 0;

  for (const scenario of scenarios) {
    let oracle: OracleResult;
    try {
      oracle = evaluateOracle(scenario);
    } catch (error) {
      executionErrors++;
      failures.push(recordFailure(scenario, { status: "execution-error", stage: "oracle", errorKind: errorKind(error), expected: null, actual: null }));
      continue;
    }
    if (oracle.status === "unsupported") {
      unsupported.push({ scenario, reason: oracle.reason });
      continue;
    }
    const { expected } = oracle;
    let actual: Outcome;
    try {
      actual = execute(scenario);
    } catch (error) {
      executionErrors++;
      failures.push(recordFailure(scenario, { status: "execution-error", stage: "fixture", errorKind: errorKind(error), expected, actual: null }));
      continue;
    }
    if (Object.is(actual, expected)) {
      passedScenarios++;
    } else {
      failedScenarios++;
      failures.push(recordFailure(scenario, { status: "mismatch", expected, actual }));
    }
  }

  return {
    summary: { totalScenarios: scenarios.length, passedScenarios, failedScenarios, executionErrors, unsupportedScenarios: unsupported.length },
    failureGroups: groupFailures(failures),
    unsupported
  };
}
