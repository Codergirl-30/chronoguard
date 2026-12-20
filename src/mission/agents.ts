import { ChatCompletionsCompatibleProvider, NoopSandbox, OmegaRuntime, ProviderRegistry, ToolRegistry,
  type AgentSpec, type ModelProvider } from "@future-agi/omega-core";
import { probes, rules } from "./billing.js";

export const LIVE_MODEL = "gpt-4.1-mini";
const providerDiagnostics = new WeakMap<ModelProvider, () => string>();
export const turnDiagnostic = (provider: ModelProvider) => providerDiagnostics.get(provider)?.() ?? "model decision or checkpoint failed";
const endpoint = "https://api.openai.com/v1/chat/completions";
export type Role = "investigator" | "reviewer";
const directions: Record<Role, string> = {
  investigator: `You investigate synthetic UTC subscription renewals. Compare expected and observed dates and the passing control. Choose the follow-up that best tests calendar normalization across a different boundary. Return only JSON {"probe":<one of ${probes.join(", ")}>}. No tools or prose.`,
  reviewer: `You review synthetic UTC renewal behavior. After comparing the baseline and selected probe, decide whether the mismatch is consistent with month overflow or whether evidence is insufficient. A correction must retain the original day when possible and preserve UTC time. Return only JSON {"cause":"month-overflow"|"insufficient","rule":<one of ${rules.join(", ")}>}. No tools, code or prose.`
};
export const agentId = (role: Role) => `chronoguard-${role}`;

export interface TurnReceipt { runId: string; traceId: string; activeMs: number; inputTokens: number | null; outputTokens: number | null }
export async function consult(role: Role, input: object, provider: ModelProvider, sessionId: string) {
  const start = performance.now();
  let calls = 0;
  const bounded: ModelProvider = { id: provider.id, supports: ["text"], honorsMaxOutputTokens: true,
    async generate(request) {
      if (++calls !== 1 || request.tools?.length) throw new Error("Model turn exceeded its tool-free budget.");
      const result = await provider.generate({ ...request, maxOutputTokens: 192 });
      if (result.toolCalls?.length || result.handoff || result.decline || result.truncation || typeof result.content !== "string" ||
          Buffer.byteLength(result.content) > 1024) throw new Error("Model did not return a bounded decision.");
      return { content: result.content, usage: result.usage };
    } };
  const spec: AgentSpec = { id: agentId(role), name: role, instructions: directions[role], model: bounded.id,
    tools: [], skills: [], handoffs: [] };
  const runtime = new OmegaRuntime({ providers: new ProviderRegistry().register(bounded), tools: new ToolRegistry(),
    sandboxFactory: () => new NoopSandbox(), autoTracing: false, journal: false, unannotatedTools: "ask" });
  const result = await runtime.run(spec, { input: JSON.stringify(input), sessionId });
  if (calls !== 1 || typeof result.content !== "string" || result.agentId !== spec.id || result.toolResults.length ||
      result.handoff || result.truncated) throw new Error("Omega did not return a decision.");
  const count = (value: number | undefined) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
  const turn: TurnReceipt = { runId: result.id, traceId: result.traceId, activeMs: Math.round(performance.now() - start),
    inputTokens: count(result.usage?.inputTokens), outputTokens: count(result.usage?.outputTokens) };
  return { decision: JSON.parse(result.content) as unknown, turn };
}

/** One SDK HTTP request per role; never follow redirects, send tools, or accept endpoint overrides. */
export function liveProvider(credential: string): ModelProvider {
  if (!credential || /\s/.test(credential)) throw new Error("Approved pilot credential is not configured.");
  let sent = false;
  let diagnostic = "HTTP dispatch not reached";
  const provider = new ChatCompletionsCompatibleProvider({ id: LIVE_MODEL, model: LIVE_MODEL, baseUrl: "https://api.openai.com/v1",
    apiKey: credential, timeoutMs: 25_000, totalTimeoutMs: 25_000, defaultMaxOutputTokens: 192,
    fetch: async (input, init) => {
      if (sent || String(input) !== endpoint || init?.method !== "POST" || typeof init.body !== "string" ||
          Buffer.byteLength(init.body) > 8192) throw new Error("Provider request outside pilot policy.");
      const payload = JSON.parse(init.body);
      if (payload.model !== LIVE_MODEL || payload.max_tokens !== 192 || payload.tools?.length || payload.stream === true) {
        throw new Error("Provider request outside pilot policy.");
      }
      sent = true;
      diagnostic = "HTTP dispatch attempted; no response received";
      const deadline = AbortSignal.timeout(25_000);
      const response = await fetch(endpoint, { ...init, redirect: "error", signal: init.signal ? AbortSignal.any([deadline, init.signal]) : deadline });
      diagnostic = `HTTP ${response.status} received`;
      if (!response.ok || !response.body) { await response.body?.cancel(); throw new Error("Provider rejected the pilot turn."); }
      const reader = response.body.getReader();
      const chunks: Buffer[] = [];
      let bytes = 0;
      try {
        for (;;) {
          const next = await reader.read();
          if (next.done) break;
          bytes += next.value.byteLength;
          if (bytes > 32768) throw new Error("Provider response exceeded pilot limit.");
          chunks.push(Buffer.from(next.value));
        }
      } finally { await reader.cancel().catch(() => undefined); }
      diagnostic = `HTTP ${response.status} body received; SDK or decision validation did not complete`;
      return new Response(Buffer.concat(chunks), { headers: { "content-type": "application/json" } });
    }
  });
  providerDiagnostics.set(provider, () => diagnostic);
  return provider;
}
