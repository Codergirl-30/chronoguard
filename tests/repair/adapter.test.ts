import assert from "node:assert/strict";
import { test } from "node:test";
import { NativeError, platformEnvironment, REPO_ROOT, runNative, type NativeResult } from "../../src/repair/native.js";
import { parseTirionResult, TIRION_OUTPUT_LIMIT } from "../../src/repair/receipt.js";
import { sendPrompt, TIRION_DEADLINE_MS } from "../../src/repair/tirion.js";

const candidate = { proposalId: "example" };
const verifiedShape = {
  schema_version: 1, outcome: { status: "completed" }, exit_code: 0, exit_classification: "success",
  final_text: JSON.stringify(candidate), structured_output: candidate, stop_reason: "end_turn",
  tools: { calls: 0, successes: 0, errors: 0, denials: 0 }, permissions: { mode: "fail-on-ask", auto_approved: 0, denied: 0 },
  model_steps: 1, sandbox_degraded: false, approval_bypass: false,
  effective_restrictions: { deny_patterns: ["*"], max_model_requests: 5, no_subagents: true, no_memory_auto_save: true }
};
const receipt = (change: Record<string, unknown> = {}): NativeResult => ({ code: 0, signal: null, stdout: Buffer.from(JSON.stringify({ ...verifiedShape, ...change })) });

test("verified v1 receipt and structured final text agree", () => {
  assert.deepEqual(parseTirionResult(receipt()), { ok: true, value: candidate });
  for (const change of [{ schema_version: 2 }, { final_text: "" }, { final_text: "{}" }, { structured_output: undefined },
    { final_text: "no JSON" }, { structured_output_error: "bad" }, { final_text: 5 }, { model_steps: 0 }, { tools: undefined }]) {
    assert.equal(parseTirionResult(receipt(change)).ok, false);
  }
  assert.equal(parseTirionResult({ ...receipt(), stdout: Buffer.from([0xff, 0xfe]) }).ok, false);
  assert.deepEqual(parseTirionResult({ ...receipt(), stdout: Buffer.alloc(TIRION_OUTPUT_LIMIT + 1) }), { ok: false, reason: "output-limit" });
});

test("transport and result exit status must both succeed", () => {
  for (const input of [{ ...receipt(), code: 1 }, { ...receipt(), code: null, signal: "SIGTERM" as const }, receipt({ exit_code: 1 }),
    receipt({ outcome: { status: "incomplete" } }), receipt({ stop_reason: "tool_use" }), receipt({ exit_classification: "other" })]) {
    assert.deepEqual(parseTirionResult(input), { ok: false, reason: "provider-failed" });
  }
});

test("unexpected tools, approvals, bypass, degradation or missing restrictions are refused", () => {
  for (const change of [
    { tools: { ...verifiedShape.tools, calls: 1 } }, { tools: { ...verifiedShape.tools, successes: 1 } },
    { tools: { ...verifiedShape.tools, denials: "0" } }, { permissions: { ...verifiedShape.permissions, auto_approved: 1 } },
    { permissions: { ...verifiedShape.permissions, denied: 1 } }, { permissions: { ...verifiedShape.permissions, mode: "allow-and-record" } },
    { sandbox_degraded: true }, { sandbox_degraded: undefined }, { approval_bypass: true }, { approval_bypass: undefined }, { model_steps: 6 },
    { effective_restrictions: { ...verifiedShape.effective_restrictions, max_model_requests: 3 } },
    { effective_restrictions: { ...verifiedShape.effective_restrictions, deny_patterns: [] } },
    { effective_restrictions: { ...verifiedShape.effective_restrictions, no_subagents: false } },
    { effective_restrictions: { ...verifiedShape.effective_restrictions, no_memory_auto_save: undefined } }
  ]) assert.deepEqual(parseTirionResult(receipt(change)), { ok: false, reason: "unsafe-result" });
});

test("Tirion receives fixed argv and bounded stdin; timeout and failures are sanitized", async () => {
  const config = { executable: "native-binary", workspace: "empty-workspace" };
  const prompt = "fixture input with $(literal) and & text";
  let calls = 0;
  const outcome = await sendPrompt(config, prompt, async (file, args, options) => {
    calls++;
    assert.equal(file, config.executable);
    assert.equal(options.input, prompt);
    assert.equal(options.timeoutMs, TIRION_DEADLINE_MS);
    assert.equal(options.maxBytes, TIRION_OUTPUT_LIMIT);
    assert.ok(!args.includes(prompt) && !args.includes("--allow-network"));
    const expected = { "--prompt": "-", "--mode": "ask", "--access": "manual", "--shell-sandbox": "required",
      "--prompt-permission-mode": "fail-on-ask", "--deny-tool": "*", "--max-model-requests": "5", "--timeout": "180",
      "--format": "result-json", "--output-schema-retries": "0" };
    for (const [flag, value] of Object.entries(expected)) {
      assert.notEqual(args.indexOf(flag), -1);
      assert.equal(args[args.indexOf(flag) + 1], value);
    }
    for (const flag of ["--no-subagents", "--no-memory-auto-save", "--in-process", "--ephemeral", "--output-schema"]) assert.ok(args.includes(flag));
    return receipt();
  });
  assert.deepEqual(outcome, { ok: true, value: candidate });
  assert.deepEqual(await sendPrompt(config, "a".repeat(24577), async () => { calls++; return receipt(); }), { ok: false, reason: "invalid-proposal" });
  assert.equal(calls, 1);
  assert.deepEqual(await sendPrompt(config, prompt, async () => { throw new NativeError("timeout"); }), { ok: false, reason: "timeout" });
  assert.deepEqual(await sendPrompt(config, prompt, async () => { throw new Error("private diagnostic"); }), { ok: false, reason: "launch-failed" });
});

test("native transport enforces a host deadline and bounds output without a provider", async () => {
  const options = { cwd: REPO_ROOT, env: platformEnvironment(), timeoutMs: 25, maxBytes: 1024 };
  await assert.rejects(runNative(process.execPath, ["--input-type=module", "-"], {
    ...options, input: "await new Promise(resolve => setTimeout(resolve, 30_000));\n"
  }), { kind: "timeout" });
  await assert.rejects(runNative(process.execPath, ["--input-type=module", "-"], {
    ...options, timeoutMs: 10_000, input: "process.stdout.write('x'.repeat(4096));\n"
  }), { kind: "output-limit" });
});
