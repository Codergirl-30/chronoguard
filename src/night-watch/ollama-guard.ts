import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { request } from "node:http";
import { freemem, homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { checkedPath, platformEnvironment, REPO_ROOT, runNative } from "../repair/native.js";
import type { CalendarGuard } from "./calendar.js";

const GiB = 2 ** 30;
export const canStart3b = (free: number) => Number.isFinite(free) && free >= 6 * GiB;
export const mustStop3b = (free: number) => !Number.isFinite(free) || free < 2 * GiB;
export const allows3bOptions = (command: string, mode: string | undefined, hosted: boolean) =>
  !hosted && (command === "resume" || (command === "start" && mode === "overnight"));
const version = "0.40.25";
const host = "127.0.0.1";
const port = 11434;
const manifestHash = "357c53fb659c5076de1d65ccb0b397446227b71a42be9d1603d46168015c9e4b";
const manifestSize = 857;
const exeHash = "78b3535503c3a79d6b8cd6eb1ae5819497b31b4ce73eac458a7c0bb1be1130ff";
const base = resolve(REPO_ROOT, "..", "ollama-local");
const exe = join(base, `v${version}`, "ollama.exe");
const models = join(homedir(), ".ollama", "models");

export function isolatedEnvironment(profile: string, store: string): NodeJS.ProcessEnv {
  const platform = platformEnvironment();
  return { SystemRoot: platform.SystemRoot, WINDIR: platform.WINDIR, TEMP: platform.TEMP, TMP: platform.TMP,
    HOME: profile, USERPROFILE: profile, APPDATA: profile, LOCALAPPDATA: profile, OLLAMA_MODELS: store,
    OLLAMA_HOST: `${host}:${port}`, OLLAMA_NO_CLOUD: "1", OLLAMA_CONTEXT_LENGTH: "2048",
    OLLAMA_NUM_PARALLEL: "1", OLLAMA_MAX_LOADED_MODELS: "1", OLLAMA_NOPRUNE: "1", OLLAMA_KEEP_ALIVE: "0",
    OLLAMA_VULKAN: "0", OLLAMA_IGPU_ENABLE: "0" };
}

async function checkedHash(path: string, expected: string, size?: number) {
  const info = await checkedPath(path);
  if (!info.isFile() || info.nlink !== 1 || (size !== undefined && info.size !== size)) throw new Error("Unexpected Ollama artifact.");
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  if (hash.digest("hex") !== expected) throw new Error("Ollama artifact hash mismatch.");
}

async function verifyArtifacts() {
  await checkedHash(exe, exeHash);
  const installed = join(models, "manifests", "registry.ollama.ai", "library", "qwen2.5", "3b");
  const file = (await checkedPath(installed)).size === manifestSize ? installed : join(models, "blobs", `sha256-${manifestHash}`);
  await checkedHash(file, manifestHash, manifestSize);
  const official = JSON.parse(await readFile(file, "utf8"));
  if (file !== installed) {
    const info = await checkedPath(installed);
    if (!info.isFile() || info.nlink !== 1 || info.size > 4096) throw new Error("Unexpected installed manifest.");
    const local = JSON.parse(await readFile(installed, "utf8"));
    const suffix = local.layers.pop();
    if (suffix?.digest !== `sha256:${manifestHash}` || suffix.size !== manifestSize || suffix.mediaType !== official.mediaType ||
        JSON.stringify(local) !== JSON.stringify(official)) throw new Error("Installed model differs from the pinned manifest.");
  }
  for (const { digest, size } of [official.config, ...official.layers]) {
    if (!/^sha256:[a-f0-9]{64}$/.test(digest) || !Number.isSafeInteger(size) || size < 0) throw new Error("Invalid model descriptor.");
    await checkedHash(join(models, "blobs", digest.replace(":", "-")), digest.slice(7), size);
  }
}

function probe(): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = request({ hostname: host, port, path: "/api/version", agent: false, signal: AbortSignal.timeout(2000) }, async response => {
      try {
        let body = "";
        for await (const chunk of response) {
          body += chunk;
          if (body.length > 1024) throw new Error("Unexpected Ollama response.");
        }
        const reported = JSON.parse(body).version;
        if (response.statusCode !== 200 || typeof reported !== "string") throw new Error("Unexpected Ollama version response.");
        resolve(reported);
      } catch (error) { reject(error); }
    });
    req.on("error", reject);
    req.end();
  });
}

async function ownsListener(pid: number | undefined, profile: string) {
  const { code, stdout } = await runNative(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "netstat.exe"),
    ["-ano", "-p", "TCP"], { cwd: base, env: isolatedEnvironment(profile, models), timeoutMs: 5000, maxBytes: 262144 });
  if (code !== 0 || !pid) return false;
  const rows = stdout.toString().split(/\r?\n/).map(line => line.trim().split(/\s+/))
    .filter(([proto, local, remote]) => proto === "TCP" && local.endsWith(`:${port}`) && remote.endsWith(":0"));
  return rows.length === 1 && rows[0][1] === `${host}:${port}` && rows[0].at(-1) === String(pid);
}

function errorCode(error: unknown) { return (error as NodeJS.ErrnoException | null)?.code; }

/** Out-of-process daemon per turn, never a desktop or pre-existing listener. No pull or install path. */
export function overnightOllamaGuard(signal: AbortSignal): CalendarGuard {
  if (process.platform !== "win32" || process.arch !== "x64") throw new Error("Guarded Ollama requires Windows x64.");
  let active = false;
  let held = false;
  return { async withTurn(action) {
    if (active || held) throw new Error("Ollama guard is held or already active.");
    if (signal.aborted || !canStart3b(freemem())) return null;
    active = true;
    try {
      await verifyArtifacts();
      if (signal.aborted || !canStart3b(freemem())) return null;
      const existing = await probe().catch(error => { if (errorCode(error) === "ECONNREFUSED") return null; throw error; });
      if (existing !== null) throw new Error("Existing Ollama listener was left untouched.");
      const profile = await mkdtemp(join(base, "watch-profile-"));
      try {
        const child = spawn(exe, ["serve"], { cwd: base, windowsHide: true, shell: false, env: isolatedEnvironment(profile, models), stdio: ["ignore", "pipe", "pipe"] });
        let exited = false;
        let log = "";
        const done = new Promise<void>(resolve => {
          const finish = () => { exited = true; resolve(); };
          child.once("error", finish); child.once("exit", finish);
        });
        for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", text => { log = (log + text).slice(-65536); });
        let stopping: Promise<void> | undefined;
        const stop = () => stopping ??= (async () => {
          if (!exited && child.pid) {
            const result = await runNative(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe"),
              ["/PID", String(child.pid), "/T", "/F"], { cwd: base, env: isolatedEnvironment(profile, models), timeoutMs: 5000, maxBytes: 4096 });
            if (result.code !== 0) throw new Error("Ollama tree termination unconfirmed.");
          }
          await Promise.race([done, wait(5000, undefined, { ref: false }).then(() => { throw new Error("Ollama shutdown unconfirmed."); })]);
        })().catch((error: unknown) => {
          held = true;
          throw error;
        });
        const interrupt = () => { held = true; void stop().catch(() => {}); };
        const monitor = setInterval(() => { if (mustStop3b(freemem())) interrupt(); }, 1000);
        signal.addEventListener("abort", interrupt, { once: true });
        try {
          const deadline = Date.now() + 60_000;
          while (!signal.aborted && !stopping && !exited && Date.now() < deadline) {
            if (/Ollama cloud disabled:\s*true/i.test(log) && /Listening on 127\.0\.0\.1:11434\b/i.test(log)) {
              const ready = await probe().catch(error => {
                if (["ECONNREFUSED", "ABORT_ERR"].includes(errorCode(error) ?? "")) return null;
                throw error;
              });
              if (ready !== null && ready !== version) throw new Error("Unexpected Ollama version.");
              if (ready === version && !exited && !stopping && !signal.aborted) {
                if (!(await ownsListener(child.pid, profile))) throw new Error("Ollama loopback listener ownership was not confirmed.");
                if (exited || stopping || signal.aborted || !canStart3b(freemem())) return null;
                return await action();
              }
            }
            await wait(500);
          }
          if (signal.aborted || stopping) return null;
          throw new Error("Cloud-disabled loopback Ollama readiness was not confirmed.");
        } finally {
          clearInterval(monitor);
          signal.removeEventListener("abort", interrupt);
          await stop();
        }
      } finally { await rm(profile, { recursive: true, force: true }); }
    } finally { active = false; }
  } };
}
