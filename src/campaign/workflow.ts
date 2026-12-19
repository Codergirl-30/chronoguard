import { NoopSandbox, OmegaRuntime, ProviderRegistry, ToolRegistry, jsonObjectSchema, tool,
  type AgentWorkflow, type AgentWorkflowNode, type JsonObject } from "@future-agi/omega-core";
import type { CampaignConfig } from "./plan.js";

export const WORKFLOW_ID = "chronoguard-investigation-campaign";
export function graph(config: CampaignConfig): AgentWorkflow {
  const actions = ["plan", ...Array.from({ length: config.years }, (_, index) => `detect-${index}`), "consolidate",
    "repair-0", "repair-1", "repair-2", "verify", "report"];
  const nodes: AgentWorkflowNode[] = [{ id: "input", kind: "input" }, ...actions.map((id): AgentWorkflowNode => ({
    id, kind: "tool", config: { tool: "campaign_stage", arguments: { action: id } }
  })), { id: "output", kind: "output", config: { inputFrom: "nodes.report.content" } }];
  return { id: WORKFLOW_ID, name: "ChronoGuard investigation campaign", version: "1", nodes, entryNodeIds: ["input"], outputNodeId: "output",
    edges: nodes.slice(1).map((node, index) => ({ id: `${nodes[index].id}-to-${node.id}`, source: nodes[index].id, target: node.id })) };
}

export function runtime(workflow: AgentWorkflow, stage: (action: string) => Promise<JsonObject>) {
  const actions = workflow.nodes.filter(node => node.kind === "tool").map(node => node.id);
  const tools = new ToolRegistry({ validateInput: true }).register(tool({ name: "campaign_stage", description: "Reconcile and execute one owned, bounded campaign stage.",
    annotations: { readOnly: false, idempotent: false, approval: { mode: "never" } },
    inputSchema: jsonObjectSchema({ action: { enum: actions } }, { required: ["action"], additionalProperties: false }),
    execute: async ({ action }) => {
      if (typeof action !== "string" || !actions.includes(action)) throw new Error("Invalid campaign stage.");
      return stage(action);
    } }));
  // Authorization is checked at campaign admission and at the native adapter boundary, not by a model.
  return new OmegaRuntime({ tools, providers: new ProviderRegistry(), sandboxFactory: () => new NoopSandbox(), journal: false,
    autoTracing: false, unannotatedTools: "ask" });
}
