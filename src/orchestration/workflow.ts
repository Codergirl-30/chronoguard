import { NoopSandbox, OmegaRuntime, ProviderRegistry, ToolRegistry, jsonObjectSchema, tool,
  type AgentWorkflow, type AgentWorkflowEdge, type AgentWorkflowNode, type JsonObject } from "@future-agi/omega-core";
import { JOB_VERSION, type JobSpec } from "./job.js";

export const batchNodeId = (index: number): string => `batch-${index}`;
const ordinal = (spec: JobSpec) => Math.ceil(spec.limit / spec.batchSize);
export const WORKFLOW_ID = "chronoguard-durable-detection";

export function buildWorkflow(spec: JobSpec): AgentWorkflow {
  const step = (id: string, name: string, args: JsonObject = {}): AgentWorkflowNode => ({
    id, kind: "tool", config: { tool: name, arguments: args, timeoutMs: 30_000 }
  });
  const nodes: AgentWorkflowNode[] = [
    { id: "input", kind: "input" }, step("initialize", "init_job"), step("generate", "generate_scenarios"),
    ...Array.from({ length: ordinal(spec) }, (_, index) => step(batchNodeId(index), "detect_batch", { index })),
    step("aggregate", "aggregate_evidence"), step("persist", "persist_evidence"),
    { id: "report", kind: "output", config: { inputFrom: "nodes.persist.content" } }
  ];
  const edge = (source: string, target: string): AgentWorkflowEdge => ({ id: `${source}-to-${target}`, source, target });
  const edges = [edge("input", "initialize"), edge("initialize", "generate"), edge("generate", batchNodeId(0))];
  for (let index = 0; index < ordinal(spec); index++) {
    const source = batchNodeId(index);
    if (index + 1 === ordinal(spec)) edges.push(edge(source, "aggregate"));
    else edges.push({ ...edge(source, "aggregate"), kind: "branch", condition: { path: "output.content.done", equals: true } },
      { ...edge(source, batchNodeId(index + 1)), kind: "fallback" });
  }
  edges.push(edge("aggregate", "persist"), edge("persist", "report"));
  return { id: WORKFLOW_ID, name: "ChronoGuard synthetic temporal detection", version: String(JOB_VERSION), entryNodeIds: ["input"], outputNodeId: "report", nodes, edges };
}

export interface WorkflowActions {
  initialize(): JsonObject;
  generate(): JsonObject;
  batch(index: number): Promise<JsonObject>;
  aggregate(): JsonObject;
  persist(): JsonObject;
}

export function buildRuntime(actions: WorkflowActions): OmegaRuntime {
  const tools = new ToolRegistry({ validateInput: true });
  const empty = jsonObjectSchema({}, { additionalProperties: false });
  const annotations = { readOnly: true, idempotent: true, approval: { mode: "never" as const } };
  const bind = (name: string, description: string, execute: () => JsonObject) =>
    tools.register(tool({ name, description, annotations, inputSchema: empty, execute }));
  bind("init_job", "Identify the claimed synthetic job.", actions.initialize);
  bind("generate_scenarios", "Generate the deterministic scenario plan.", actions.generate);
  tools.register(tool({ name: "detect_batch", description: "Evaluate one bounded batch against the synthetic playground.", annotations,
    inputSchema: jsonObjectSchema({ index: { type: "integer", minimum: 0, maximum: 99 } }, { required: ["index"], additionalProperties: false }),
    execute: async input => {
      if (typeof input.index !== "number" || !Number.isInteger(input.index)) throw new TypeError("Invalid batch index.");
      return actions.batch(input.index);
    }
  }));
  bind("aggregate_evidence", "Combine the committed batch receipts.", actions.aggregate);
  // This tool stages the report in memory; only the owned checkpoint callback writes to disk.
  bind("persist_evidence", "Stage the reviewed evidence artifact for checkpoint persistence.", actions.persist);
  return new OmegaRuntime({ tools, providers: new ProviderRegistry(), sandboxFactory: () => new NoopSandbox(),
    autoTracing: false, journal: false, unannotatedTools: "ask" });
}
