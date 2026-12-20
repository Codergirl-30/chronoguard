import { AgentWorkflowRunner } from "@future-agi/omega-core";
import { fingerprint } from "../orchestration/job.js";
import { openJobStore, ownerAlive, TIMEZONE_VERSION } from "../orchestration/store.js";
import { proposalId } from "../repair/proposal.js";
import { admitLiveCampaign, type LiveWatchOwner } from "../repair/live-admission.js";
import { qualityForRevision } from "../quality/store.js";
import type { InvokeTirion, ModelResponse } from "../repair/service.js";
import { CATEGORIES, sha256, TARGET, type ReadSource } from "../repair/source.js";
import { FAILURE_KINDS } from "../repair/store.js";
import { detect, detectionReceipt, repair, verify } from "./children.js";
import { campaignId, consolidate, eligibility, normalize, partitions, type CampaignConfig } from "./plan.js";
import { decode, encode, MAX_RUNS, now, type Snapshot, type State } from "./store.js";
import { graph, runtime } from "./workflow.js";

export interface Dependencies { readSource: ReadSource; provider?: { mode: "mock" | "live"; invoke: InvokeTirion } }
export interface Event { campaignId: string; event: "claimed" | "checkpoint" | "stopped" | "provider-reserved"; at: string; checkpoint: string | null; run: number; stage?: string }
export interface Controls { signal?: AbortSignal; log?: (event: Event) => void;
  /** Trusted integration probe: after the child returns, before any parent stage commit. */
  afterChild?: (stage: string, id: string) => Promise<void>;
  /** An outer scheduler may hold the shared supervisor lease around each child. */
  claimChild?: (kind: "detection" | "repair" | "verification", id: string) => Promise<() => Promise<void>>;
  allowProvider?: () => boolean;
  liveWatch?: LiveWatchOwner }

async function project(id: string, { state, checkpoint }: Snapshot) {
  const plan = partitions(state.config);
  const coverage = consolidate(state.detections);
  const status = state.phase === "running" && !ownerAlive(state.owner!) ? "interrupted" : state.phase;
  const repairs = coverage.categories.map(category => {
    const assignment = state.assignments?.find(item => item.categories.includes(category));
    const repair = state.repairs.find(item => item.assignment.id === assignment?.id);
    const row = repair?.attempts.find(item => item.category === category);
    const proposed = row?.statuses.includes("pending-verification") ?? false;
    const verification = category === "auth" && proposed && state.verification?.repairId === repair?.assignment.id ? state.verification : null;
    return { category, repairId: assignment?.id ?? null, proposalId: row?.proposalId ?? null, providerStatuses: row?.statuses ?? [],
      proposalStatus: proposed ? "proposed" : repair?.status === "identity-conflict" ? "identity-conflict" : row ? "no-proposal" :
        state.config.mode === "offline" ? "offline" : assignment ? "not-run" : "unassigned",
      verificationStatus: verification?.report.verdict ?? (category === "auth" ? "pending" : "unsupported"), applied: false };
  });
  return { schemaVersion: 1, campaignId: id, sourceRevision: state.config.revision, configuration: state.config, status, runs: state.runs,
    startedAt: state.startedAt, completedAt: status === "completed" ? state.stoppedAt : null, stoppedAt: state.stoppedAt,
    elapsedMs: Math.max(0, Date.parse(state.stoppedAt ?? checkpoint?.createdAt ?? state.startedAt) - Date.parse(state.startedAt)),
    reason: state.phase === "running" && status === "interrupted" ? "worker-terminated" : state.reason,
    plannedPartitions: plan, completedPartitions: state.detections.map(({ coverage, evidence, ...receipt }) => receipt),
    remainingPartitions: plan.slice(state.detections.length).map(row => row.id), coverage, repairs,
    repairCheckpoints: state.repairs.map(row => ({ id: row.assignment.id, checkpoint: row.checkpoint, status: row.status })),
    provider: { mode: state.config.mode, budget: state.config.requestBudget, reserved: state.reservations.length,
      remaining: state.config.requestBudget - state.reservations.length, attempts: state.reservations,
      accounting: "Reservations are charged before dispatch; an unconfirmed response does not prove that a request ran or did not run." },
    plannedVerification: state.verificationIntent, verification: state.verification, unresolved: repairs.filter(row => row.verificationStatus !== "passed"),
    verificationLimits: "Restricted authentication semantics only; billing and scheduling verification are unsupported. No proposal is applied or executed as host code.",
    qualityEvidence: { sonarQube: await qualityForRevision(state.config.revision) }, recovery: state.recovery, reconciled: state.reconciled,
    checkpoint: checkpoint && { id: checkpoint.id, phase: checkpoint.phase, next: checkpoint.nextNodeIds } };
}

export async function inspectCampaign(id: string) {
  const store = await openJobStore(id, false);
  try {
    const record = await store.get(id);
    if (!record) throw new Error("Unknown campaign ID.");
    return project(id, decode(id, record));
  } finally { store.close(); }
}

export async function startCampaign(config: CampaignConfig, deps: Dependencies, controls: Controls = {}) {
  const normal = normalize(config);
  return execute(campaignId(normal), normal, deps, controls);
}
export async function resumeCampaign(id: string, deps: Dependencies, controls: Controls = {}) {
  return execute(id, null, deps, controls);
}

async function execute(id: string, fresh: CampaignConfig | null, deps: Dependencies, controls: Controls) {
  const store = await openJobStore(id, fresh !== null);
  try {
    const known = await store.get(id);
    const config = fresh ?? (known ? decode(id, known).state.config : undefined);
    if (!config) throw new Error("Unknown campaign ID.");
    if ((config.mode === "offline" && deps.provider) || (config.mode !== "offline" && deps.provider?.mode !== config.mode)) {
      throw new Error("Campaign provider mode requires matching explicit authorization.");
    }
    if (config.mode === "live") await admitLiveCampaign(id, config.scope, config.requestBudget, controls.liveWatch);
    const readSource: ReadSource = async (category, revision) => {
      const value = await deps.readSource(category, revision);
      if (value.category !== category || value.revision !== revision || value.targetFile !== TARGET[category] || value.hash !== sha256(value.source)) {
        throw new Error("Invalid campaign source binding.");
      }
      return value;
    };
    const hashes = {} as State["hashes"];
    for (const category of CATEGORIES) hashes[category] = (await readSource(category, config.revision)).hash;
    const claim = await store.saveIf(id, record => {
      if (fresh) {
        if (record) throw new Error("Campaign already exists; inspect or resume by ID.");
        return encode(id, { checkpoint: null, state: { config, timezoneVersion: TIMEZONE_VERSION, hashes, phase: "running",
          owner: process.pid, runs: 1, startedAt: now(), stoppedAt: null, reason: null, planned: false, detections: [], assignments: null,
          repairs: [], verificationIntent: null, verification: null, reservations: [], recovery: [], reconciled: [] } });
      }
      if (!record) throw new Error("Unknown campaign ID.");
      const { state, checkpoint } = decode(id, record);
      if (state.phase === "completed" || state.runs >= MAX_RUNS) throw new Error("Campaign is completed or its recovery budget is exhausted.");
      if (state.phase === "running" && ownerAlive(state.owner!)) throw new Error("Campaign is owned by a live worker.");
      if (CATEGORIES.some(category => hashes[category] !== state.hashes[category])) throw new Error("Campaign source changed.");
      const run = state.runs + 1;
      const reason = state.phase === "running" ? "worker-terminated" : state.phase;
      return encode(id, { checkpoint, state: { ...state, phase: "running", owner: process.pid, runs: run, stoppedAt: null, reason: null,
        recovery: [...state.recovery, { run, reason, at: now(), checkpoint: checkpoint?.id ?? null }] } }, record);
    });
    if (!claim) throw new Error("Campaign claim failed.");
    let saved = decode(id, claim);
    const run = saved.state.runs;
    const save = async (update: (current: Snapshot) => Snapshot, traceId?: string) => {
      const result = await store.saveIf(id, record => {
        if (!record) throw new Error("Campaign record disappeared.");
        const current = decode(id, record);
        if (current.state.owner !== process.pid || current.state.runs !== run) throw new Error("Campaign ownership lost.");
        return encode(id, update(current), record, traceId);
      });
      if (!result) throw new Error("Campaign checkpoint write failed.");
      saved = decode(id, result);
    };
    const log = (event: Event["event"], stage?: string) => {
      try { controls.log?.({ campaignId: id, event, stage, at: now(), checkpoint: saved.checkpoint?.id ?? null, run }); } catch { /* Observation cannot change the campaign. */ }
    };
    const boundRead: ReadSource = async (category, revision) => {
      const source = await readSource(category, revision);
      if (source.hash !== hashes[category]) throw new Error("Campaign source changed.");
      return source;
    };
    const plan = partitions(config);
    const workflow = graph(config);
    let staged: ((state: State) => State) | undefined;
    let stage = "reconcile";
    let accountingFailed = false;
    const same = (a: unknown, b: unknown) => fingerprint("campaign-handoff", a) === fingerprint("campaign-handoff", b);
    const verifyCommitted = async () => {
      for (const [i, receipt] of saved.state.detections.entries()) if (!same(await detectionReceipt(plan[i]), receipt)) throw new Error("Prior detection changed.");
      for (const row of saved.state.repairs) {
        const receipt = saved.state.detections.find(value => value.id === row.assignment.detectionId)!;
        if (!same((await repair(row.assignment, receipt, config.revision, { readSource: boundRead, invoke: async () => ({ ok: false, reason: "unsafe-result" }) }, true)).receipt, row)) throw new Error("Prior repair changed.");
      }
      if (saved.state.verification && !same((await verify(saved.state.verification.repairId, true)).receipt, saved.state.verification)) throw new Error("Prior verification changed.");
    };
    const childDone = async (kind: State["reconciled"][number]["kind"], childId: string, reused: boolean, update: (state: State) => State) => {
      await controls.afterChild?.(stage, childId);
      staged = state => update(reused ? { ...state, reconciled: [...state.reconciled, { kind, id: childId, run, at: now() }] } : state);
    };
    const withChild = async <T>(kind: "detection" | "repair" | "verification", childId: string, work: () => Promise<T>) => {
      const release = await controls.claimChild?.(kind, childId);
      try { return await work(); } finally { await release?.(); }
    };
    const engine = runtime(workflow, async action => {
      stage = action;
      const state = saved.state;
      if (action === "plan") staged = current => ({ ...current, planned: true });
      else if (action.startsWith("detect-")) {
        const index = Number(action.slice(7));
        if (!state.planned || state.detections.length !== index) throw new Error("Unexpected detection handoff.");
        // The native reader checks the complete tracked source scope on every call.
        await boundRead("auth", config.revision);
        const result = await withChild("detection", plan[index].id, () => detect(plan[index]));
        await childDone("detection", result.receipt.id, result.reused, current => ({ ...current, detections: [...current.detections, result.receipt] }));
      } else if (action === "consolidate") {
        if (state.detections.length !== plan.length) throw new Error("Incomplete detection ledger.");
        consolidate(state.detections);
        const assignments = eligibility(state.detections);
        staged = current => ({ ...current, assignments });
      } else if (action.startsWith("repair-")) {
        const assignment = state.assignments?.[Number(action.slice(7))];
        if (assignment && config.mode !== "offline") {
          const detection = state.detections.find(row => row.id === assignment.detectionId)!;
          const invoke: InvokeTirion = async (prompt, binding) => {
            if (controls.signal?.aborted) return { ok: false, reason: "interrupted", termination: "confirmed" };
            if (accountingFailed || controls.allowProvider?.() === false) return { ok: false, reason: "unsafe-result", termination: "confirmed" };
            if (!binding || !assignment.categories.includes(binding.category) || binding.sourceHash !== hashes[binding.category] ||
                binding.proposalId !== proposalId(assignment.detectionId, detection.evidenceHash, binding.category, binding.sourceHash) ||
                (binding.slot !== 1 && binding.slot !== 2)) {
              accountingFailed = true;
              return { ok: false, reason: "unsafe-result", termination: "confirmed" };
            }
            if (saved.state.reservations.length >= config.requestBudget) return { ok: false, reason: "budget-exhausted", termination: "confirmed" };
            let dispatched = false;
            try {
              await save(current => {
                const existing = current.state.reservations;
                if (existing.length >= config.requestBudget || existing.some(row => row.proposalId === binding.proposalId && row.slot === binding.slot)) throw new Error("Duplicate or exhausted reservation.");
                return { ...current, state: { ...current.state, reservations: [...existing, { repairId: assignment.id, category: binding.category,
                  proposalId: binding.proposalId, slot: binding.slot, at: now(), result: "reserved" }] } };
              });
              log("provider-reserved", stage);
              let response: ModelResponse;
              dispatched = true;
              try { response = await deps.provider!.invoke(prompt, binding); } catch { response = { ok: false, reason: "launch-failed" }; }
              if (!response.ok && !FAILURE_KINDS.includes(response.reason)) response = { ok: false, reason: "provider-failed", termination: response.termination };
              if (config.mode === "live" && response.termination !== "confirmed") response = { ok: false, reason: "termination-unconfirmed" };
              const result = response.ok ? "received" : response.reason;
              await save(current => ({ ...current, state: { ...current.state, reservations: current.state.reservations.map(row =>
                row.proposalId === binding.proposalId && row.slot === binding.slot ? { ...row, result } : row) } }));
              return response;
            } catch { accountingFailed = true; return { ok: false, reason: "unsafe-result", termination: dispatched ? "uncertain" : "confirmed" }; }
          };
          const result = await withChild("repair", assignment.id, () => repair(assignment, detection, config.revision, {
            readSource: boundRead, invoke, signal: controls.signal,
            live: config.mode === "live" ? { campaignId: id, watch: controls.liveWatch } : undefined
          }));
          if (accountingFailed) throw new Error("Campaign request accounting failed.");
          await childDone("repair", assignment.id, result.reused, current => ({ ...current, repairs: [...current.repairs, result.receipt] }));
        }
      } else if (action === "verify") {
        const auth = state.repairs.find(row => row.attempts.some(attempt => attempt.category === "auth" && attempt.statuses.includes("pending-verification")));
        if (auth) {
          await boundRead("auth", config.revision);
          let release: (() => Promise<void>) | undefined;
          const result = await verify(auth.assignment.id, false, async verificationId => {
            const intent = { id: verificationId, repairId: auth.assignment.id };
            if (saved.state.verificationIntent) {
              if (!same(saved.state.verificationIntent, intent)) throw new Error("Campaign verification plan changed.");
            } else await save(current => ({ ...current, state: { ...current.state, verificationIntent: intent } }));
            release = await controls.claimChild?.("verification", verificationId);
          }).finally(async () => release?.());
          await childDone("verification", result.receipt.id, result.reused, current => ({ ...current, verification: result.receipt }));
        }
      } else if (action !== "report") throw new Error("Unrecognized campaign stage.");
      return { campaignId: id, stage: action };
    });
    log("claimed");
    const stop = async (phase: "failed" | "interrupted", reason: string) => {
      await save(current => ({ ...current, state: { ...current.state, phase, owner: null, reason, stoppedAt: now() } }));
      log("stopped", stage);
    };
    try {
      await verifyCommitted();
      if (controls.signal?.aborted) await stop("interrupted", "shutdown-requested");
      else {
        const runner = new AgentWorkflowRunner({ runtime: engine, journal: false, durability: "sync", maxConcurrency: 1, maxSupersteps: workflow.nodes.length + 1,
          onCheckpoint: async (checkpoint, context) => {
            if (checkpoint.phase !== "after_superstep" && checkpoint.phase !== "finished") return;
            await save(({ state }) => {
              const updated = staged?.(state) ?? state;
              const next: State = checkpoint.phase === "finished" ? { ...updated, phase: "completed", owner: null,
                reason: "planned-work-finished", stoppedAt: now() } : updated;
              return { state: next, checkpoint };
            }, context.traceId);
            staged = undefined;
            log("checkpoint", stage);
          } });
        const input = { input: { campaignId: id }, drain: controls.signal };
        const result = saved.checkpoint ? await runner.resume(workflow, input, { checkpoint: saved.checkpoint }) : await runner.run(workflow, input);
        if (saved.state.phase === "running") {
          if (controls.signal?.aborted && result.status === "waiting") await stop("interrupted", "shutdown-requested");
          else await stop("failed", `stage-failed:${stage}`);
        }
      }
    } catch {
      if (saved.state.phase === "running") await stop("failed", `stage-failed:${stage}`);
    }
    return project(id, saved);
  } finally { store.close(); }
}
