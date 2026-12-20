const quotaCodes = new Set(["insufficient_quota", "billing_hard_limit_reached", "billing_not_active"]);
const dnsCodes = new Set(["ENOTFOUND", "EAI_AGAIN"]);
const tlsCodes = new Set(["CERT_HAS_EXPIRED", "DEPTH_ZERO_SELF_SIGNED_CERT", "SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "ERR_TLS_CERT_ALTNAME_INVALID"]);
const timeoutCodes = new Set(["ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT"]);

function textProperty(value: unknown, key: string): string {
  if (typeof value !== "object" || value === null) return "";
  const field = (value as Record<string, unknown>)[key];
  return typeof field === "string" ? field : "";
}

export function transportDiagnostic(error: unknown, signal: AbortSignal) {
  const cause = error instanceof Error ? error.cause : undefined;
  const code = textProperty(cause, "code") || textProperty(error, "code");
  if (signal.aborted || textProperty(error, "name") === "TimeoutError" || timeoutCodes.has(code)) return "transport: timed out or cancelled";
  if (dnsCodes.has(code)) return "transport: DNS lookup failed";
  if (tlsCodes.has(code)) return "transport: TLS certificate validation failed";
  return "transport: no HTTP response (connection, TLS, or redirect rejection)";
}

/** Return only fixed categories and a numeric status, never raw provider fields or exception strings. */
export function httpDiagnostic(status: number, body: Uint8Array = new Uint8Array()) {
  let code = "";
  try {
    const parsed = JSON.parse(new TextDecoder().decode(body)) as { error?: unknown } | null;
    code = textProperty(parsed?.error, "code");
  } catch { /* A non-JSON error still has a usable status. */ }
  const category = status === 401 ? "authentication rejected" :
    status === 402 || quotaCodes.has(code) ? "billing or quota rejected" :
    status === 403 ? "permission or access policy rejected" :
    status === 404 ? "model or endpoint unavailable; check model access" :
    status === 429 ? code === "rate_limit_exceeded" ? "rate limit reached" : "rate or quota limit; provider reason not confirmed" :
    status === 400 || status === 422 ? "request payload rejected" :
    status >= 500 ? "provider or gateway failure" : "provider rejected request";
  return `HTTP ${status}: ${category}`;
}
