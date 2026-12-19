import { NoopSandbox, OmegaRuntime, ProviderRegistry, ToolRegistry, jsonObjectSchema, tool,
  type AgentWorkflow, type AgentWorkflowNode, type JsonObject } from "@future-agi/omega-core";
import type { Category } from "../temporal/scenario.js";
import { CATEGORIES } from "./source.js";

export const REPAIR_WORKFLOW = "chronoguard-durable-repair-proposals";
export type AttemptStep = "invoke" | "validate" | "persist";
export type RepairAction = "load" | "select" | "request" | AttemptStep | "aggregate";
export function stepId(step: AttemptStep, category: Category, slot: number) { return `${step}-${category}-${slot}`; }

export function repairGraph(selection: Category | null): AgentWorkflow {
  const step = (id: string, action: RepairAction, category?: Category, slot?: number, timeoutMs = 75_000): AgentWorkflowNode => ({
    id, kind: "tool", config: { tool: "repair_step", timeoutMs, arguments: { action, category: category ?? null, slot: slot ?? null } }
  });
  const nodes: AgentWorkflowNode[] = [{ id: "input", kind: "input" }, step("load", "load"), step("select", "select")];
  for (const category of selection ? [selection] : CATEGORIES) {
    nodes.push(step(`request-${category}`, "request", category));
    for (let slot = 1; slot <= (selection ? 1 : 2); slot++) {
      for (const action of ["invoke", "validate", "persist"] as const) {
        nodes.push(step(stepId(action, category, slot), action, category, slot, action === "invoke" ? 270_000 : 75_000));
      }
    }
  }
  nodes.push(step("aggregate", "aggregate"), { id: "report", kind: "output", config: { inputFrom: "nodes.aggregate.content" } });
  return { id: REPAIR_WORKFLOW, name: "ChronoGuard repair proposals (no application)", version: "1", entryNodeIds: ["input"], outputNodeId: "report", nodes,
    edges: nodes.slice(1).map((node, i) => ({ id: `${nodes[i].id}-to-${node.id}`, source: nodes[i].id, target: node.id })) };
}

export function repairRuntime(execute: (args: JsonObject) => Promise<JsonObject>): OmegaRuntime {
  const tools = new ToolRegistry({ validateInput: true }).register(tool({
    name: "repair_step", description: "Run a fixed ChronoGuard repair workflow stage without applying generated code.",
    annotations: { readOnly: false, idempotent: true, risk: "low", approval: { mode: "never" } },
    inputSchema: jsonObjectSchema({
      action: { enum: ["load", "select", "request", "invoke", "validate", "persist", "aggregate"] },
      category: { enum: [...CATEGORIES, null] }, slot: { enum: [1, 2, null] }
    }, { required: ["action", "category", "slot"], additionalProperties: false }), execute
  }));
  return new OmegaRuntime({ tools, providers: new ProviderRegistry(), sandboxFactory: () => new NoopSandbox(),
    autoTracing: false, journal: false, unannotatedTools: "ask" });
}
