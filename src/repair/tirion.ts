import { lstat, opendir } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { NativeError, checkedPath, platformEnvironment, REPO_ROOT, resolveNative, runNative, type NativeRunner } from "./native.js";
import { PROMPT_LIMIT, proposalSchema } from "./proposal.js";
import { MAX_MODEL_REQUESTS, parseTirionResult, TIRION_OUTPUT_LIMIT } from "./receipt.js";
import type { InvokeTirion, ModelResponse } from "./service.js";
import { consumeLiveTicket } from "./live-admission.js";

export const TIRION_DEADLINE_MS = 185_000;

export const TIRION_ARGS = Object.freeze([
  "--prompt", "-", "--mode", "ask", "--access", "manual", "--shell-sandbox", "required",
  "--prompt-permission-mode", "fail-on-ask", "--no-subagents", "--no-memory-auto-save", "--deny-tool", "*",
  "--max-model-requests", String(MAX_MODEL_REQUESTS), "--timeout", "180", "--in-process", "--ephemeral", "--format", "result-json",
  "--max-output-tokens", "4096", "--output-schema", JSON.stringify(proposalSchema), "--output-schema-retries", "0"
]);

export interface TirionInstallation { readonly executable: string; readonly workspace: string; readonly home?: string }

function outsideRepo(path: string): boolean {
  const rel = relative(REPO_ROOT, path);
  return Boolean(rel) && (isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`));
}

async function checkWorkspace(path: string): Promise<void> {
  if (!outsideRepo(path) || !(await checkedPath(path)).isDirectory()) {
    throw new Error("Tirion needs a dedicated empty workspace outside the repository.");
  }
  const dir = await opendir(path);
  try { if (await dir.read()) throw new Error("Tirion workspace must be empty."); }
  finally { await dir.close(); }
  // Do not inherit a different project's worktree, instructions, or shared config.
  for (let current = path; ; current = dirname(current)) {
    for (const marker of [".git", ".tirion", "AGENTS.md", "tirion-settings.toml"]) {
      try { await lstat(join(current, marker)); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; throw error; }
      throw new Error("The Tirion workspace inherits repository files or instructions.");
    }
    if (current === dirname(current)) break;
  }
}

/** Per-run native transport; no shell, arbitrary args, or inherited secret environment. */
export async function tirionAdapter(config: TirionInstallation): Promise<InvokeTirion> {
  if (process.platform !== "win32") throw new Error("The contained live Tirion launcher is only supported on Windows.");
  const launcher = join(REPO_ROOT, "native", "windows-job", "dist", "chronoguard-job.exe");
  if (!(await checkedPath(launcher)).isFile()) throw new Error("Build the Windows Job Object launcher before live repair.");
  const executable = await resolveNative(config.executable, "tirion");
  await checkWorkspace(config.workspace);
  if (config.home && (!outsideRepo(config.home) || !(await checkedPath(config.home)).isDirectory())) {
    throw new Error("Expected an existing Tirion home outside the repository.");
  }
  return async (prompt, binding) => {
    if (!consumeLiveTicket(binding?.ticket)) return { ok: false, reason: "unsafe-result" };
    // Recheck the workspace immediately before sending sources; races by a privileged local actor are outside the trust model.
    try { await checkWorkspace(config.workspace); }
    catch { return { ok: false, reason: "unsafe-result", termination: "confirmed" }; }
    if (binding?.signal?.aborted) return { ok: false, reason: "interrupted", termination: "confirmed" };
    let termination: ModelResponse["termination"] = "confirmed";
    const result = await sendPrompt({ ...config, executable }, prompt, async (file, args, options) => {
      termination = "uncertain";
      const child = await runNative(launcher, [String(options.timeoutMs), file, ...args], {
        ...options, timeoutMs: options.timeoutMs + 5000, signal: binding?.signal
      });
      if (child.signal === null && (child.code === 0 || child.code === 71 || child.code === 72 || child.code === 73)) {
        termination = "confirmed";
      }
      if (child.code === 72) throw new NativeError("timeout");
      if (child.code === 73) throw new NativeError("launch-failed");
      return child;
    });
    return { ...result, termination };
  };
}

export async function sendPrompt(config: TirionInstallation, prompt: string, run: NativeRunner): Promise<ModelResponse> {
  if (!prompt.trim() || Buffer.byteLength(prompt) > PROMPT_LIMIT) return { ok: false, reason: "invalid-proposal" };
  try {
    const env = platformEnvironment();
    if (config.home) env.TIRION_HOME = config.home;
    const result = await run(config.executable, TIRION_ARGS, { cwd: config.workspace, env, timeoutMs: TIRION_DEADLINE_MS, maxBytes: TIRION_OUTPUT_LIMIT, input: prompt });
    return parseTirionResult(result);
  } catch (error) {
    return { ok: false, reason: error instanceof NativeError ? error.kind : "launch-failed" };
  }
}
