import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { platformEnvironment, REPO_ROOT, runNative } from "../../src/repair/native.js";

const launcher = join(REPO_ROOT, "native/windows-job/dist/chronoguard-job.exe");
const fixture = join(REPO_ROOT, "experiments/windows-job-poc/dist/job_probe.exe");
const options = { cwd: REPO_ROOT, env: platformEnvironment(), timeoutMs: 10000, maxBytes: 8192 };
const win = { skip: process.platform !== "win32" };

test("production launcher confirms normal completion, refuses breakaway, cleans descendants and confirms timeout", win, async () => {
  const run = (ms: number, mode: string) => runNative(launcher, [String(ms), fixture, mode], options);
  assert.equal((await run(4000, "--exit")).code, 0);
  const denied = await run(4000, "--breakaway");
  assert.equal(denied.code, 0);
  assert.match(denied.stdout.toString(), /PASS deliberate breakaway/);
  assert.equal((await run(4000, "--tree-exit")).code, 71);
  assert.equal((await run(750, "--tree-wait")).code, 72);
  assert.equal((await runNative(launcher, ["4000", `${fixture}.missing`], options)).code, 73);
});

test("killing a launcher closes its private job; transport cancellation is not confirmation", win, async () => {
  const result = await runNative(fixture, [], options);
  assert.equal(result.code, 0);
  assert.match(result.stdout.toString(), /running in an existing Windows job/);
  assert.match(result.stdout.toString(), /PASS launcher termination: both previously live job members exited/);
  const controller = new AbortController();
  const running = runNative(launcher, ["5000", fixture, "--tree-wait"], { ...options, signal: controller.signal });
  const timer = setTimeout(() => controller.abort(), 250);
  try { await assert.rejects(running, { kind: "interrupted" }); }
  finally { clearTimeout(timer); }
});
