import { canonicalJson } from "../temporal/evidence.js";
import type { NativeResult } from "./native.js";
import { object, PROMPT_LIMIT } from "./proposal.js";
import type { ModelResponse } from "./service.js";

export const MAX_MODEL_REQUESTS = 5;
export const TIRION_OUTPUT_LIMIT = 128 * 1024;
const utf8 = new TextDecoder("utf-8", { fatal: true });
const bad = (reason: "provider-failed" | "unsafe-result" | "malformed-response" | "output-limit"): ModelResponse => ({ ok: false, reason });

/** Version 1 receipt fields verified against the operator's successful headless run. */
export function parseTirionResult(result: NativeResult): ModelResponse {
  const failedProcess = result.code !== 0 || result.signal !== null;
  if (result.stdout.length > TIRION_OUTPUT_LIMIT) return bad("output-limit");
  let envelope: Record<string, unknown>;
  try { envelope = object(JSON.parse(utf8.decode(result.stdout))); }
  catch { return bad(failedProcess ? "provider-failed" : "malformed-response"); }
  if (envelope.schema_version !== 1) return bad(failedProcess ? "provider-failed" : "malformed-response");
  try {
    const tools = object(envelope.tools);
    const permissions = object(envelope.permissions);
    const restrictions = object(envelope.effective_restrictions);
    const modelSteps = envelope.model_steps;
    if (Object.keys(tools).length !== 4 || ["calls", "successes", "errors", "denials"].some(key => tools[key] !== 0) ||
        Object.keys(permissions).length !== 3 || permissions.mode !== "fail-on-ask" || permissions.auto_approved !== 0 || permissions.denied !== 0 ||
        envelope.sandbox_degraded !== false || envelope.approval_bypass !== false ||
        !Array.isArray(restrictions.deny_patterns) || restrictions.deny_patterns.length !== 1 || restrictions.deny_patterns[0] !== "*" ||
        restrictions.max_model_requests !== MAX_MODEL_REQUESTS || restrictions.no_subagents !== true || restrictions.no_memory_auto_save !== true ||
        typeof modelSteps !== "number" || !Number.isInteger(modelSteps) || modelSteps < 0 || modelSteps > MAX_MODEL_REQUESTS) return bad("unsafe-result");
    if (failedProcess || envelope.exit_code !== 0 || envelope.exit_classification !== "success" ||
        object(envelope.outcome).status !== "completed" || envelope.stop_reason !== "end_turn") return bad("provider-failed");
    if (modelSteps === 0 || envelope.error != null || envelope.incomplete != null || envelope.structured_output_error != null ||
        typeof envelope.final_text !== "string" || !envelope.final_text.trim() || Buffer.byteLength(envelope.final_text) > PROMPT_LIMIT) return bad("malformed-response");
    const final = object(JSON.parse(envelope.final_text));
    const structured = object(envelope.structured_output);
    return canonicalJson(final) === canonicalJson(structured) ? { ok: true, value: structured } : bad("malformed-response");
  } catch { return bad(failedProcess ? "provider-failed" : "malformed-response"); }
}
