import { request } from "node:http";
import type { ModelProvider } from "@future-agi/omega-core";

export const LOCAL_MODEL = "qwen2.5:7b";
export const SMALL_LOCAL_MODEL = "qwen2.5:3b";
const maxOutputTokens = 192;
const maxResponseBytes = 32_768;
const localErrors = new WeakMap<ModelProvider, string>();
export const localDiagnostic = (provider: ModelProvider) => localErrors.get(provider);

// No arbitrary URLs, redirects, proxy, credentials, tools, or daemon startup from ChronoGuard.
function requestLocal(body: string, signal: AbortSignal): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const req = request({ hostname: "127.0.0.1", port: 11434, path: "/api/chat", method: "POST", agent: false, signal,
      headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body) } }, async res => {
      try {
        if (res.statusCode !== 200) throw new Error("Local daemon rejected request.");
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of res) {
          size += chunk.length;
          if (size > maxResponseBytes) throw new Error("Local response exceeds byte limit.");
          chunks.push(chunk);
        }
        resolve(Buffer.concat(chunks));
      } catch (error) {
        res.destroy();
        reject(error);
      }
    });
    req.on("error", reject);
    req.end(body);
  });
}

// The injectable transport is for tests; the CLI never supplies a transport or endpoint override.
export function ollamaProvider(transport = requestLocal, model: typeof LOCAL_MODEL | typeof SMALL_LOCAL_MODEL = LOCAL_MODEL): ModelProvider {
  let sent = false;
  const provider: ModelProvider = {
    id: model, supports: ["text"], honorsMaxOutputTokens: true,
    async generate(input) {
      if (sent) throw new Error("Local provider already attempted this turn.");
      localErrors.set(provider, "local request rejected before dispatch");
      if (input.tools?.length || input.maxOutputTokens !== maxOutputTokens) throw new Error("Local turn exceeds its policy.");
      const messages = input.messages.map(({ role, content }) => {
        if ((role !== "system" && role !== "user") || typeof content !== "string") throw new Error("Unsupported local prompt.");
        return { role, content };
      });
      const body = JSON.stringify({ model, messages, stream: false, format: "json",
        options: { num_predict: maxOutputTokens, temperature: 0, ...(model === SMALL_LOCAL_MODEL ? { num_thread: 4 } : {}) } });
      if (Buffer.byteLength(body) > 8192) throw new Error("Local request exceeds byte limit.");
      sent = true;
      localErrors.set(provider, "local transport or daemon failed; check the loopback daemon and installed model");
      const response = await transport(body, AbortSignal.timeout(120_000));
      localErrors.set(provider, "local response was invalid, truncated, or outside policy");
      if (response.byteLength > maxResponseBytes) throw new Error("Local response exceeds byte limit.");
      const output = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(response));
      if (output?.model !== model || output.done !== true || output.done_reason !== "stop" ||
          !Number.isSafeInteger(output.eval_count) || output.eval_count < 0 || output.eval_count > maxOutputTokens ||
          output.message?.role !== "assistant" ||
          typeof output.message.content !== "string" || (output.message.tool_calls !== undefined &&
            (!Array.isArray(output.message.tool_calls) || output.message.tool_calls.length !== 0))) throw new Error("Invalid local completion.");
      localErrors.set(provider, "local completion did not yield a valid Omega decision");
      const usage = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
      return { content: output.message.content, usage: { inputTokens: usage(output.prompt_eval_count), outputTokens: usage(output.eval_count) } };
    }
  };
  return provider;
}
