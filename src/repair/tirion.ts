import { lstat, opendir } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { NativeError, checkedPath, platformEnvironment, REPO_ROOT, resolveNative, runNative, type NativeRunner } from "./native.js";
import { PROMPT_LIMIT, proposalSchema } from "./proposal.js";
import { MAX_MODEL_REQUESTS, parseTirionResult, TIRION_OUTPUT_LIMIT } from "./receipt.js";
import type { InvokeTirion, ModelResponse } from "./service.js";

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
  const executable = await resolveNative(config.executable, "tirion");
  await checkWorkspace(config.workspace);
  if (config.home && (!outsideRepo(config.home) || !(await checkedPath(config.home)).isDirectory())) {
    throw new Error("Expected an existing Tirion home outside the repository.");
  }
  return async prompt => {
    // Recheck the workspace immediately before sending sources; races by a privileged local actor are outside the trust model.
    try { await checkWorkspace(config.workspace); }
    catch { return { ok: false, reason: "unsafe-result" }; }
    return sendPrompt({ ...config, executable }, prompt);
  };
}

export async function sendPrompt(config: TirionInstallation, prompt: string, run: NativeRunner = runNative): Promise<ModelResponse> {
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
