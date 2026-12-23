import { AgentWorkflowRunner, NoopSandbox, OmegaRuntime, ProviderRegistry, ToolRegistry, jsonObjectSchema, tool,
  workflowRunRecord, type AgentWorkflow } from "@future-agi/omega-core";
import { fingerprint } from "../orchestration/job.js";
import { openJobStore } from "../orchestration/store.js";
import { validRevision } from "../repair/source.js";
import { publicIdentity, type Assessment, type Expected } from "./sonar.js";
import { qualityForRevision } from "./store.js";

const graph: AgentWorkflow = {
  id: "chronoguard-sonar-review-v1", name: "SonarQube release review triage", entryNodeIds: ["triage"], outputNodeId: "receipt",
  nodes: [{ id: "triage", kind: "tool", config: { tool: "triage_quality_gate", arguments: {} } },
    { id: "receipt", kind: "output", config: { inputFrom: "nodes.triage.content" } }],
  edges: [{ id: "triage-to-receipt", source: "triage", target: "receipt" }]
};

export function reviewDecision(expected: Expected, assessment: Assessment) {
  const evidence = assessment.status === "available" ? assessment.evidence : null;
  const bound = evidence?.revision === expected.revision && evidence.organization === expected.organization && evidence.projectKey === expected.projectKey;
  // A project dashboard link is not an analysis-specific citation.
  const analysis = bound && new URL(evidence.referenceUrl).pathname === "/api/qualitygates/project_status" ? evidence : null;
  const gate = analysis?.qualityGate ?? null;
  const reason = assessment.status !== "available" ? assessment.reason : !bound ? "evidence-binding" :
    !analysis ? "analysis-reference-required" : gate === "OK" ? "gate-passed" : gate === "ERROR" ? "gate-failed" : "gate-not-passing";
  return {
    revision: expected.revision, organization: expected.organization, projectKey: expected.projectKey,
    action: gate === "OK" ? "queue-human-release-review" : "hold-release-review",
    reason, gate, analysisId: analysis?.analysisId ?? null, analyzedAt: analysis?.analyzedAt ?? null,
    referenceUrl: analysis?.referenceUrl ?? null,
    provenance: analysis ? "manual-import" : null, independentlyAuthenticated: false, releaseAuthorized: false
  } as const;
}

/** Insert a local review queue entry (or hold) only after the Omega graph succeeds. */
export async function runQualityReview(expected: Expected) {
  if (!validRevision(expected.revision) || !publicIdentity(expected.organization) || !publicIdentity(expected.projectKey)) {
    throw new Error("Full revision and SonarQube project identity required.");
  }
  const assessment = await qualityForRevision(expected.revision);
  const decision = reviewDecision(expected, assessment);
  const id = fingerprint(graph.id, { decision, evidence: assessment.status === "available" ? assessment.evidence : null });
  const store = await openJobStore(id, true);
  try {
    const commit = async () => {
      const tools = new ToolRegistry({ validateInput: true }).register(tool({
        name: "triage_quality_gate", description: "Choose a local human review handoff or hold from validated SonarQube evidence.",
        annotations: { readOnly: true, idempotent: true, approval: { mode: "never" } },
        inputSchema: jsonObjectSchema({}, { additionalProperties: false }),
        execute: () => reviewDecision(expected, assessment)
      }));
      const runtime = new OmegaRuntime({ tools, providers: new ProviderRegistry(), sandboxFactory: () => new NoopSandbox(),
        autoTracing: false, journal: false, unannotatedTools: "ask" });
      const input = { input: { id } };
      const run = await new AgentWorkflowRunner({ runtime, journal: false, durability: "sync", maxConcurrency: 1, maxSupersteps: 3 }).run(graph, input);
      if (run.status !== "succeeded" || fingerprint(graph.id, run.output) !== fingerprint(graph.id, decision)) {
        throw new Error("Omega did not produce the expected review decision.");
      }
      return workflowRunRecord({ workflow: graph, input, run: { ...run, id }, metadata: { decisionId: id } });
    };
    const existing = await store.get(id);
    const candidate = existing ? null : await commit();
    const saved = candidate ? await store.saveIf(id, before => before ?? candidate) : existing;
    if (!saved || saved.workflowId !== graph.id || saved.metadata?.decisionId !== id || saved.run.status !== "succeeded" ||
        fingerprint(graph.id, saved.run.output) !== fingerprint(graph.id, decision)) {
      throw new Error("Invalid review queue entry.");
    }
    return { id, traceId: saved.traceId, recordedAt: saved.createdAt, ...decision };
  } finally { store.close(); }
}
