# ChronoGuard

ChronoGuard is a local temporal testing agent. It investigates synthetic software failures across
calendar and timezone boundaries, persists its progress with Omega, and presents the evidence in a
loopback dashboard and Morning Dossier. It can request repair proposals when separately authorized,
but never applies or executes them. Independent candidate verification currently covers only the
restricted authentication contract for Tirion proposals. The separate calendar mission below can
verify a named billing rule; it does not accept generated billing or scheduling source.

## Night Shift submission

Start with the [final Morning Dossier](docs/NIGHT-SHIFT.md) for the sanitized logs, exact-revision results, and what the runs do **not** establish. Use the [offline replay commands](docs/NIGHT-SHIFT.md#reproduce-the-30-case-campaign) and the [three-minute recording outline](docs/DEMO.md). The replay needs Node 24 and locked npm dependencies, but no provider credentials or live model.

## Start here: offline Night Watch rehearsal

Use a clean checkout, Node.js 22.18+ (Node 24 is used in CI), npm, and a native Git executable. Install
locked dependencies once with `npm ci --ignore-scripts`. The rehearsal itself needs no provider
credentials, Tirion installation, SonarQube access, or standalone `omega` CLI.

From PowerShell at the repository root:

```powershell
npm ci --ignore-scripts
$env:TSX_DISABLE_CACHE = '1'
$gitExe = (Get-Command git.exe -CommandType Application | Select-Object -First 1).Source
$revision = git rev-parse --verify HEAD
node --import tsx src/night-watch/cli.ts start --mode rehearsal --revision $revision --label rehearsal-01 --git-exe $gitExe
```

The short rehearsal runs in the foreground and prints a report. Use a new label for a new run. Copy
the watch ID and a completed detection ID from `investigations[].detection` to inspect the evidence or
start the local dashboard:

```powershell
$watchId = 'replace-with-the-watch-id'
$detectionId = 'replace-with-a-completed-detection-id'
node --import tsx src/night-watch/cli.ts inspect --watch $watchId
node --import tsx src/dashboard/server.ts --detection $detectionId --watch $watchId
```

Open the loopback address printed by the dashboard. A rehearsal is not a six-hour endurance run.
Runtime evidence stays local. See [Night Watch Mode](#night-watch-mode-phase-9) for resume, export, and
the real schedule; use `npm run test:regression` for the passing checks. `npm run test:temporal`
separately exercises the intentionally failing seeded benchmark.

## Calendar mission: investigate, hand off, verify

This short mission exercises two Omega `AgentSpec` roles on synthetic UTC billing. The investigator
chooses a follow-up from three calendar probes after seeing a mismatch and a passing control. The
reviewer sees the resulting evidence and selects a hypothesis and a named correction. ChronoGuard
checks that rule against its separate calendar oracle, including leap-century, rollover, and held-out
controls. The approved rules are ordinary checked-in functions; no generated source runs or is applied.

From a clean Windows candidate checkout, with locked dependencies installed:

```powershell
$revision = git rev-parse --verify HEAD
powershell -NoProfile -File scripts/calendar-pilot.ps1 -Fixture -StopAtHandoff
powershell -NoProfile -File scripts/calendar-pilot.ps1 -Fixture
node --import tsx src/dashboard/server.ts --calendar-revision $revision --calendar-mode fixture
```

Fixture mode runs the actual Omega runtime with scripted decisions, **not a live model**. On a new
revision, the first process commits the investigator's receipt and exits. The second starts at review.
An existing completed checkpoint is reused; the launcher does not replay committed turns. To see
both stages on a new revision, open the dashboard after the first command and refresh after the second.
The calendar view shows committed Omega run/trace IDs and input fingerprints, the case comparisons,
the independent rule verdict, and separately labeled revision-bound SonarQube evidence. The local
read-only view recomputes observations and checks with the current dashboard build. It neither invokes
agents nor applies corrections. See the [three-minute demo](docs/DEMO.md).

### Local inference — no hosted account or API key

[The Night Shift FAQ](https://www.wemakedevs.org/hackathons/nightshift) lists local Ollama and LM
Studio as alternatives to paying for model usage. ChronoGuard implements an explicit **Ollama** mode;
it does not switch providers automatically on failure. Prepare your own trusted Ollama installation
with the local `qwen2.5:7b` model already downloaded. Turn off Ollama cloud features according to its
[local FAQ](https://docs.ollama.com/faq), restart the daemon, and confirm its startup log shows cloud
features are disabled. Keep the daemon bound to `127.0.0.1:11434`; do not use a proxy or remote tunnel.
ChronoGuard cannot independently authenticate the daemon's configuration. It does not install it,
download models, or launch the daemon.

Once the approved local server and model are ready, in the clean candidate checkout on Windows:

```powershell
$revision = git rev-parse --verify HEAD
powershell -NoProfile -File scripts/calendar-pilot.ps1 -UseLocalOllama -StopAtHandoff
powershell -NoProfile -File scripts/calendar-pilot.ps1 -UseLocalOllama
node --import tsx src/dashboard/server.ts --calendar-revision $revision --calendar-mode local
```

Local mode has its own revision-bound ledger, so it cannot reuse or reset a hosted reservation. It sends
at most one request per role to the local daemon, with no credentials, no tools, no redirects and no cloud
fallback. An uncommitted local turn is held rather than replayed. Distinguish live local model decisions
from the scripted fixture and from hosted pilot decisions. A short local mission, even when successful,
does not establish the separately required six-hour unattended run.

### Hosted diagnostic pilot — separate approval required

Use the exact full SHA in the operator's approval, from a clean candidate checkout in a trusted terminal.
Both held pilot revisions are refused. Do not substitute a current HEAD if it differs from the approval.

```powershell
$approvedRevision = 'PASTE-THE-FULL-SHA-FROM-THE-APPROVAL'
powershell -NoProfile -File scripts/calendar-pilot.ps1 -AuthorizeDiagnosticPilot -ApprovedRevision $approvedRevision
```

The launcher prompts for a dedicated credential and supplies it only to the Node child. Do not paste the
credential in chat, set it in the parent shell, or write it to disk. The investigator request doubles as
the connectivity test: if it fails or does not commit, the reviewer never runs. No standalone provider
probe, model fallback, redirects, tools, or automatic retries. The fixed route is OpenAI `gpt-4.1-mini`
Chat Completions over HTTPS: two requests maximum, each at most 8 KiB of request JSON and 192 output
tokens. Sends only fixed instructions and synthetic calendar observations. Require an approved spend
ceiling and verify project pricing and model access before starting; the launcher limits requests and
tokens, not the provider's invoice.

| Safe diagnostic | Next action (no retries) |
| --- | --- |
| SDK or local request policy before dispatch | Check the approved build and local configuration. |
| DNS, TLS, timeout, or no HTTP response | Check the operator host's network and proxy policy. Do not disable TLS or filtering. Dispatch can be uncertain. |
| HTTP 401 | Check the dedicated credential, without showing it. |
| HTTP 402 or allowlisted quota code | Check project billing and quota in an authorized provider view. |
| HTTP 403 or 404 | Check key scope, endpoint permission, model entitlement or availability. |
| HTTP 429, ambiguous reason | Check quota and rate limits; a bare status does not distinguish them. |
| HTTP success but invalid body, envelope or decision | Investigate the reported parse, validation, or checkpoint stage without exposing raw responses. |

After dispatch starts, any uncommitted turn is held even if the reported error suggests no charge.
Historical reservations are never replayed or reset; a local reservation alone does not prove HTTP
dispatch or provider billing. `--calendar-mode live` on the **dashboard** only inspects a closed ledger.
The pilot does not start Tirion, change its hold, submit a SonarQube analysis, or change hosted settings.
Night Watch remains a separate offline scheduler, not a six-hour model mission.

## Durable synthetic detection (Phase 3)

This is a local, synthetic workflow. It does not connect to production tools or repair the seeded
bugs. Run from the repository root with the installed dependencies and Node **22.18+** (`node:sqlite`).
PowerShell examples (on POSIX, use `export TSX_DISABLE_CACHE=1` and ordinary shell assignment):

```powershell
$env:TSX_DISABLE_CACHE = '1' # Keep the TypeScript loader from caching outside the workspace.
$revision = git rev-parse --verify HEAD

# Start and run to completion; copy the displayed Job ID for inspect.
node --import tsx src/orchestration/cli.ts start --from 2027-01-01 --to 2028-12-31 --reference 2027-07-01 --seed 42 --revision $revision

# Start a separate job and stop after two committed batches (a different batch size gives a new ID).
node --import tsx src/orchestration/cli.ts start --from 2027-01-01 --to 2028-12-31 --reference 2027-07-01 --seed 42 --revision $revision --batch-size 40 --interrupt-after 2

# Use the second job's ID to inspect, resume in a fresh process, and read the final JSON report.
node --import tsx src/orchestration/cli.ts inspect --job <job-id>
node --import tsx src/orchestration/cli.ts resume --job <job-id>
node --import tsx src/orchestration/cli.ts inspect --job <job-id> --json

# Run the passing orchestrator and detector tests; this excludes the intentionally red benchmarks.
node --import tsx --test tests/orchestration/jobs.test.ts tests/detector/generator.test.ts tests/detector/detector.test.ts
```

Replace `<job-id>` with the actual hexadecimal ID (without brackets). `resume` also accepts
`--interrupt-after N`; it counts newly committed batches in that invocation. Find the latest Omega
checkpoint, pending node, batch count, and attempt in `inspect`. The requested pause is a successful
command with job status `interrupted`; a dead owner is shown as `worker-terminated`, and an execution
failure as `failed`. Findings in a completed report do not fail the command. The job ID is derived
from the sweep settings, batch size, and source revision; starting the same job twice is rejected.
The revision is an operator-supplied provenance label, not a checkout verification: run from a clean
checkout of that revision if the evidence must describe exactly that source.

**Durability.** Omega 1.5.0's `AgentWorkflowRunner` executes the input, initialization, generation,
batch, aggregate, persist, and report nodes. Its synchronous `onCheckpoint` hook waits before going
on to the next superstep. The local `SqliteWorkflowRunStore.saveIf` makes conditional writes atomic;
`AgentWorkflowRunner.resume` restores Omega's saved execution state. ChronoGuard uses that transaction
to commit the latest successful checkpoint together with the batch receipt and report evidence.
It validates the graph, job ID, scenario plan, checkpoint/receipt agreement, and a SHA-256 snapshot
checksum. Failed or interrupted computation before a commit can run again with the same batch ID;
committed evidence is not appended a second time. This is **not** exactly-once execution. The crash
test kills a child after it computes its second batch, verifies the first batch is still the latest
commit, and confirms that replay produces the same detection report.

**Local limits.** Each sweep is capped at 1,000 scenarios, with batches of 10–100, a maximum of ten
attempts, and no automatic workflow retries. Keep `.chronoguard-runtime/` on a trusted local disk with
one OS user/PID namespace. A SQLite transaction claims each job; an existing live PID blocks other
workers, and a dead PID permits takeover. PID reuse or inability to query the owner can conservatively
block takeover; there is no multi-host lease or lock override. Runtime files and SQLite sidecars are
ignored; symlinks and hard-linked database files are rejected, but this is not isolation from another
process that can modify the runtime directory. Checksums detect inconsistency, not a malicious rewrite
that also recomputes the checksum. Recovery expects the same code and compatible ICU/timezone data.
The workflow has no model providers, external tracing, shell commands, credentials, or network calls.

## Durable repair proposals (Phase 4)

Phase 4 does not apply patches. It reads a **completed** detection job, proposes one replacement per
mismatch category, and writes only validated proposal artifacts and sanitized attempt outcomes to
`.chronoguard-runtime/`. Accepted proposals are **pending isolated verification**; no generated code is
run on the host, even during tests. The original benchmark files are not changed.

Live repair requires the Windows Job Object launcher; there is no direct-spawn fallback. Build it
locally from the trusted source in an **x64 Native Tools Command Prompt for Visual Studio** with MSVC
and the Windows SDK. From the repository root:

```bat
if not exist native\windows-job\dist mkdir native\windows-job\dist
cl.exe /nologo /std:c++17 /EHsc /W4 /WX /D_WIN32_WINNT=0x0A00 /Fo:native\windows-job\dist\launcher.obj /Fe:native\windows-job\dist\chronoguard-job.exe native\windows-job\launcher.cpp
```

The launcher is loaded from that fixed, Git-ignored `dist` directory. Rebuild it when the source
changes; do not substitute an unreviewed binary. It attaches the target to a non-breakaway private
job before execution, verifies membership, and checks that the whole job is empty. Failure to attach
prevents launch. Windows job nesting under the active host sandbox must work without changing policy.

From PowerShell, select trusted native programs and an existing empty, independent workspace for the
headless process. Do not use a workspace inside a checkout or under project instructions. Use a trusted
Tirion installation and existing authenticated provider configuration already suitable for unattended
use (no personal memory attachments, startup hooks, or automatic integrations). The adapter does not
change those settings. It strips the inherited environment down to OS/profile-path variables; it does
not support forwarding environment-based API keys. Supply `--tirion-home` with a vetted, already
configured home if it is not the installation default. Any authenticated provider call sends the
bounded synthetic repair prompt to that provider under the installation's normal privacy settings.

```powershell
$env:TSX_DISABLE_CACHE = '1'
$tirion = (Get-Command tirion -CommandType Application).Source
$git = (Get-Command git -CommandType Application).Source
$emptyWorkspace = 'C:\path\to\existing-empty-tirion-workspace'
$detectionId = 'replace-with-a-completed-detection-id'

# Runs the proposal workflow (up to two Tirion invocations per category).
node --import tsx src/repair/cli.ts start --detection $detectionId --tirion-exe $tirion --git-exe $git --tirion-workspace $emptyWorkspace

# To stop at an Omega checkpoint, add --interrupt-after 7 to start or resume.
$repairId = 'replace-with-the-printed-repair-id'
node --import tsx src/repair/cli.ts inspect --repair $repairId
node --import tsx src/repair/cli.ts resume --repair $repairId --tirion-exe $tirion --git-exe $git --tirion-workspace $emptyWorkspace
node --import tsx src/repair/cli.ts inspect --repair $repairId --json

# Controlled compatibility smoke: only after explicit authorization, use a dedicated test
# checkout at a clean, reviewed revision and a new completed synthetic auth detection.
# Keep the existing sandbox fully enabled and do not run this alongside another live job.
$smokeDetectionId = 'replace-with-a-separate-completed-detection-id'
node --import tsx src/repair/cli.ts live-smoke --detection $smokeDetectionId --category auth --tirion-exe $tirion --git-exe $git --tirion-workspace $emptyWorkspace

# Offline mocked tests. Does not launch Tirion or contact a provider.
node --import tsx --test tests/repair/adapter.test.ts tests/repair/security.test.ts tests/repair/workflow.test.ts
```

For the controlled smoke, build the launcher, run the harmless Windows fixture tests first, and use a
trusted, vetted Tirion profile with the approved test provider. The `live-smoke` command above permits
one headless invocation; that invocation can use up to five internal model requests. Inspect the
printed repair ID with `inspect --json`. Require a `pending-verification` proposal for compatibility
success: acceptance requires both a valid restrictive receipt and confirmed whole-job exit. If the
launcher, sandbox, or receipt fails, or termination is unconfirmed, stop for review; do not retry or
relax policy. No generated source is executed by this check.

Use a detection job generated from the same checked-out Git commit. ChronoGuard compares HEAD,
index entries and raw file bytes against the Git tree for tracked source, tests, and selected scaffold
and CI files (accepting CRLF only when it normalizes to the recorded blob). It verifies the target
source hash immediately before and after a model response. The adapter rejects shims, relative paths,
filesystem aliases and Windows non-PE executables; it does not authenticate a binary's publisher.
Keep the local OS account, binary paths, checkout, settings and runtime directory trusted. An
independent empty workspace prevents this launch from using the ChronoGuard checkout as its context;
it does not override how Tirion handles its own already-configured startup settings. No agent network
permission is granted. Tirion's authenticated provider connection is separate.

The headless adapter sends `--prompt -` through stdin, requires the manual/ask and sandbox restrictions,
denies all tools, and checks the versioned `result-json` receipt and structured response independently.
Each request has a 24 KiB prompt budget, a 128 KiB combined output budget, a 180-second Tirion timeout,
a 185-second launcher deadline plus bounded termination observation, at most five internal model
requests, and no Tirion output-schema retry. ChronoGuard's TypeScript AST
check preserves the exact exported signature and type-only imports and permits only a narrow language
and API subset. It can reject valid TypeScript and does not prove behavior or make execution safe.

**Recovery:** Omega runs explicit load, select, request, invoke, validate, persist, and report nodes
and waits for each synchronous checkpoint write. ChronoGuard atomically reserves an attempt before
launching Tirion, then commits its validated proposal and Omega checkpoint together. Before dispatch,
standalone repair, campaign, and Night Watch also acquire the same persisted live admission slot.
A Night Watch binds its live campaign, eligible repair IDs, and budget before the scheduled work;
standalone commands cannot take over those repairs or use a separate budget to resume them.

A timeout with confirmed whole-job exit still consumes the attempt. Cancellation, output overflow, or
launcher loss without a positive exit acknowledgement leaves a durable hold: no further live dispatch
in that runtime, including after a restart. Do not delete or reset the ledger to retry. Older runtime
history with pre-containment repair attempts or live watches is treated conservatively; keep it for
inspection, offline detection, verification and reports. Live admission is per checkout runtime, not
host-wide. An already persisted proposal is not requested again. This prevents duplicate committed
proposals, not duplicate provider-side work. Local single-worker/PID limitations from Phase 3 still
apply. One repair job is keyed to each detection job; an opt-in single-category smoke job cannot
be expanded later. Provider diagnostics and raw result envelopes are never saved by ChronoGuard.

## Restricted authentication verification (Phase 5)

This offline MVP reads a completed Phase 4 authentication proposal and its bound detection report.
It parses the original and replacement TypeScript as data, lowers a single return expression to a
small instruction set, and evaluates that expression using only the two injected epoch timestamps.
It never emits or runs candidate JavaScript, calls a provider, applies a patch, or modifies the repair
record. Billing and scheduling are not supported.

```powershell
$env:TSX_DISABLE_CACHE = '1'
node --import tsx src/verification/cli.ts start --repair REPAIR_ID
# To pause after committing the benchmark controls, add --interrupt-after 4 to start.
node --import tsx src/verification/cli.ts inspect --verification VERIFICATION_ID
node --import tsx src/verification/cli.ts resume --verification VERIFICATION_ID
node --import tsx --test tests/verification/auth.test.ts
```

Use the `verificationId` from the JSON output for inspect or resume. Completed non-passing reports
return a nonzero exit code; a requested interruption is resumable. A second start for the same inputs
is refused. Source and evidence hashes are checked on resume; the source revision is inherited from the
bound Phase 3/4 records, not a fresh assertion about checkout HEAD. Original auth file bytes must
match the persisted original hash. Reports include three benchmark controls, every stored authentication
failure reproduction, all authentication scenarios from the detection plan, and 96 deterministic sweep
cases. The regenerated plan must match the detector’s committed ordered scenario IDs and digest. Replay
and detection coverage are separate strata, so the same scenario can appear in both. Each case
records the oracle outcome and the interpreted original and replacement results, or an explicit
unsupported reason. The original must still fail the exact expiry boundary and preserve normal controls.

Omega commits verification batch receipts and synchronous checkpoints together in a separate database
under `.chronoguard-runtime/`. An uncommitted batch can be recomputed; committed receipts are not
appended twice. Existing trusted-local-storage and single-worker assumptions apply. A pass means only
**passed restricted semantic verification for the reported cases**. The exact subset is one exported
function with the two type-only imports, no locals or loops, and a boolean literal or supported numeric
comparison of decimal integers and injected date timestamps. Unsupported code is not approximated.
The TypeScript parser and interpreter are trusted code; this is not OS isolation, a full TypeScript
execution test, or a proof about untested inputs.

## Automatic offline recovery (Phase 6)

Run from the checkout root. Select existing durable job IDs explicitly; the supervisor never scans the
runtime directory for work. Repeat `--job` to select multiple jobs (up to 16, processed serially).

```powershell
$env:TSX_DISABLE_CACHE = '1'
node --import tsx src/supervisor/cli.ts --job detection:DETECTION_ID
node --import tsx src/supervisor/cli.ts --job repair:REPAIR_ID --job verification:VERIFICATION_ID --deadline-ms 75000
node --import tsx --test --test-concurrency=1 tests/supervisor/recovery.test.ts
```

Replace the placeholders with literal 64-character lowercase job IDs. The default per-worker deadline
is 75 seconds, configurable from 1–120 seconds. A deadline terminates only the child launched by this
supervisor. Ctrl+C stops new reservations and lets the current worker finish or reach that deadline;
it does not terminate an unrelated process. JSON Lines report observed workflow state, checkpoint ID,
progress, recovery attempts and monotonic elapsed time, ending with a summary. A completed workflow
is a successful lifecycle outcome, not a claim that its detector found no bugs or verification passed.
Non-completed outcomes return exit 1 (shutdown returns 130).

Workers call the existing Omega resume APIs, using the original job checkpoints and workflow owner
claims; the supervisor does not implement a second workflow runner. A separate checksummed accounting
record under `.chronoguard-runtime/` reserves each launch atomically before starting it. A job gets at
most three supervisor reservations across process restarts, with persisted backoff, independent of the
workflow's own cap. Live owners are never taken over. Failed jobs are not automatically retried;
missing, wrong-kind, corrupt and otherwise unreadable evidence is not treated as permission to resume.
An unconfirmed worker termination blocks further automatic attempts. A crash before spawning can still
consume a reservation. This is a trusted, single-host/PID-namespace mechanism: PID reuse can block
recovery, and if the supervisor itself is killed, its deadline timer does not survive. A surviving
worker's workflow ownership still prevents a concurrent resume.

**Repair is offline.** The supervisor can finish remaining local steps after a proposal is persisted,
or account for a previously reserved but lost response. It stops at a checkpoint before preparing or
starting new provider work and reports `offline-blocked`; it neither launches Tirion nor substitutes a
mock response into a real job. A response lost between provider execution and proposal persistence
cannot be recovered by this supervisor. The existing reservation remains accounted for and an accepted,
persisted proposal is never requested again. This is not exactly-once provider execution.

## The Midnight Bureau dashboard

### Fresh checkout: headquarters and the 30-fixture archive

Use Node 24, npm and Git. Run these PowerShell commands from a fresh checkout of this revision.
They create new **synthetic** evidence locally; no private runtime, model credentials, or hosted
services are needed. Stop if any command fails. If a run is interrupted, follow the
[campaign recovery instructions](docs/temporal-reliability.md#reproduce-without-historical-data)
instead of deleting its checkpoint.

```powershell
npm ci --ignore-scripts
$env:TSX_DISABLE_CACHE = '1'
$revision = git rev-parse --verify HEAD
$detection = node --import tsx src/orchestration/cli.ts start --from 2027-01-01 --to 2028-12-31 --reference 2027-07-01 --seed 42 --revision $revision --json | ConvertFrom-Json
$expanded = node --import tsx src/mission/iso-week-cli.ts --expanded --label temporal-review-01 | ConvertFrom-Json
$lordHowe = node --import tsx src/mission/iso-week-cli.ts --follow-up $expanded.id | ConvertFrom-Json
$daily = node --import tsx src/mission/iso-week-cli.ts --follow-up $lordHowe.id | ConvertFrom-Json
node --import tsx src/mission/temporal-backlog-cli.ts
node --import tsx src/dashboard/server.ts --detection $detection.jobId --campaign --dossier $daily.id
```

Open `http://127.0.0.1:4780/`. The bureau index links to **Temporal campaign**, which should
show **30 of 30** verified fixtures, and **Investigation dossier**, which shows the Lord Howe
baseline (3 mismatches) and candidate (0) across 8 cases. These are new local receipts, not
copies of the historical campaign. Forensic Lab and Night Watch remain navigable, but linked
proposals, a completed watch, and model-backed agent receipts are not supplied by this replay.
The [published Morning Dossier](docs/NIGHT-SHIFT.md) documents the separate historical evidence.

### Existing local evidence

The dashboard accepts only explicitly selected local jobs. Supply the detection ID and optionally
its related repair and verification IDs. If you already have matching saved records, set
`$detectionId`, `$repairId` and `$verificationId` from their saved reports. Omit the optional
flags for records you do not have.

```powershell
node --import tsx src/dashboard/server.ts --detection $detectionId --repair $repairId --verification $verificationId
```

Open `http://127.0.0.1:4780/` after starting the server (or select a different `--port`). In **Morning Dossier**, use **Print / Save as PDF** or
**Export report JSON**. The server binds only to IPv4 loopback, rejects cross-origin/foreign Host
requests, and serves allowlisted assets and projected reports only. It is not an authenticated multi-user
service. Keep it local to a trusted OS account and checkout.

To connect the bureau to other retained evidence on the same port, add any of these options to the
`--detection` launch. The bureau index links to each selected scope:

- `--campaign` opens the 30-fixture campaign catalogue. It checks saved local receipts; unavailable
  records are labelled rather than recreated. Four fixtures share a workflow and its metric totals.
- `--dossier ID` opens one separately selected temporal investigation without replacing headquarters.
- `--calendar-revision FULL_SHA --calendar-mode local-3b` opens the committed calendar agent turns.
  Add `--agent-runtime DIRECTORY` only if those saved turn receipts are in another local runtime
  directory. This is a startup-only selection; no request can change the directory or the mission.

The campaign is deterministic fixture evidence, not model-backed agent work. The calendar mission
shows committed agent decisions separately from the independent check; neither scope applies repairs.
The standalone `--iso-week` and `--calendar-revision` modes still work without a detection selection.

The dashboard opens closed SQLite snapshots in immutable read-only mode, validates persisted job
checksums and relationships, and refuses snapshots with active journal sidecars or detected changes
while reading. Close workers before refreshing. The latest retained checkpoint and persisted retry
accounting are shown; previous checkpoints or recovery events that were never retained are not
reconstructed. The Chronoscope groups evidence by UTC date and preserves each reproduction's zone.
Repair text is rendered as text, never applied or executed. Original source appears only when its hash
matches the proposal. Source comparison aligns matching lines and marks additions and removals; it is not a patch. Verification
counts include overlap between replay and detection coverage and do not certify isolated execution.

## Autonomous investigation campaign (Phase 8A)

Use Node **22.18+**, the installed Omega SDK, and an absolute path to a native Git executable. The
source gate requires the requested full revision to match HEAD and the tracked source scope to match
its Git blobs. Run from a clean checkout of the revision containing the coordinator. No part of the
campaign applies a patch, executes a candidate, or contacts a production system.

```powershell
$env:TSX_DISABLE_CACHE = '1'
$gitExe = (Get-Command git -CommandType Application | Select-Object -First 1).Source
$revision = git rev-parse HEAD
node --import tsx src/campaign/cli.ts start --revision $revision --git-exe $gitExe --profile rehearsal --progress
node --import tsx src/campaign/cli.ts inspect --campaign $campaignId
node --import tsx src/campaign/cli.ts resume --campaign $campaignId --git-exe $gitExe --progress
```

Set `$campaignId` to the full ID printed at launch or in the JSON report. `start` defaults to an
offline 2028 rehearsal. For an extended offline campaign, add `--profile extended --first-year 2027
--years 4`; the year count is bounded at 12. `--seed` and `--limit` control the deterministic generator
and each annual partition's scenario cap (at most 1,000). Calendar anchor ranges do not overlap;
coverage includes expiry, month/year boundaries and supported default timezone controls/offset changes.
The run finishes when useful planned work is exhausted. `--progress` writes sanitized JSONL to stderr;
stdout contains the report. An interrupted run exits 2, a failed run exits 1, and a completed run (which
can contain unresolved findings) exits 0.

Live start is opt-in via `--authorize-live --request-budget N --tirion-exe PATH --tirion-workspace
EMPTY_DIR` (optionally `--tirion-home PATH`). Live resume requires the same explicit mode and native
options, not a new budget. The campaign has at most six provider reservations and six coordinator runs,
counting the initial run. An attempt is charged before dispatch and can remain unconfirmed after a crash.
Never equate these reservations with exactly-once provider execution. Mock responses are injected only
in the integration tests; the CLI has no mock-provider shortcut.

Omega's input/tool/output workflow and synchronous checkpoint callbacks commit typed handoffs and the
parent checkpoint together in local SQLite. A single owner holds the campaign, and completed children
are reconciled by deterministic ID if their parent barrier was lost. Interrupts drain at workflow
barriers; a native provider call already in flight is bounded by the adapter, not forcibly cancelled by
this coordinator. Keep `.chronoguard-runtime/` on trusted local storage. This coordinator reuses child
ownership and does not change the independent supervisor's offline-only policy. A conflicting existing
single-category repair is not widened or rerun. Auth verification uses the selected repair's bound
detection partition and the existing independent controls, not every campaign partition. Billing and
scheduling verification remain unsupported. No six-hour run is claimed.

## SonarQube Cloud repository quality evidence (Phase 8B)

The GitHub workflow runs the explicit **passing** regression suite on pull-request heads and pushes
to `main` with `contents: read` and no OIDC permission. Node 24's built-in test runner produces
`coverage/lcov.info`. Only a push to `main` uploads that file and runs the SonarQube job, which retains
its pinned actions and secretless OIDC authentication. On that push, both jobs check out the pushed
SHA. The scanner downloads the SHA-named LCOV artifact from the same workflow run and reports that
same SHA to SonarQube. Pull requests do not upload coverage for the scanner or run OIDC analysis.

Before relying on this boundary, separately verify that the server-side SonarQube Cloud OIDC binding
accepts only the intended repository, workflow and `main` push context and rejects pull-request and
other ref contexts. Verify GitHub's `main` branch protection or rulesets separately; the workflow
filter does not enforce or prove either hosted control.

No temporal benchmark cases were removed or changed: `npm run test:temporal` still runs the
intentionally red contract assertions; CI uses `npm run test:coverage` instead. Local alternatives
are `npm run test:regression` (no LCOV) and `npm run test:coverage` (same regression suite with LCOV).

**Manual import, not authenticated retrieval.** The configured OIDC action authenticates scanner
submission; this repository has no established read credential or retrieval contract for completed
analyses. ChronoGuard never requests credentials or contacts SonarQube Cloud. Keep the existing GitHub
OIDC project binding in SonarQube Cloud. After a real scan has finished processing, use an authorized
SonarQube Cloud view or export to obtain the project, full analyzed revision, analysis ID, timestamp,
and the gate and measures **for that analysis**. Do not pair an old analysis ID with the current
project's gate or metrics. Omit a metric if the UI/export cannot tie it to that analysis; if the gate
itself cannot be tied to the analysis, do not import the record. Do not import scanner submission
metadata as a completed analysis or paste authentication headers/tokens into the input file.

The input is a bounded JSON object with exactly these top-level fields:

| Field | Value |
| --- | --- |
| `schemaVersion` | `1` |
| `organization`, `projectKey` | The configured SonarQube Cloud organization and project keys |
| `revision` | Full lowercase Git SHA analyzed by SonarQube Cloud, not a branch name |
| `analysisId`, `analyzedAt` | SonarQube analysis key and actual timestamp normalized to ISO UTC (`Z`) |
| `qualityGate` | Raw `OK`, `ERROR`, `WARN`, or `NONE` from the analysis; `NONE` means SonarQube returned no computed gate |
| `metrics` | Object of available numeric measures: `reliability_rating`, `security_rating`, `sqale_rating`, their multi-quality counterparts `software_quality_reliability_rating`, `software_quality_security_rating`, `software_quality_maintainability_rating`, plus `coverage` and `duplicated_lines_density`. Ratings are integers 1–5 and percentages are 0–100. Use `{}` when no measures can be attributed. |
| `referenceUrl` | HTTPS on `sonarcloud.io`: `/api/qualitygates/project_status?analysisId=…` for the exact analysis, or `/project/activity?id=…` or `/dashboard?id=…` for its project, with no additional query fields |

```powershell
node --import tsx src/quality/cli.ts import --file $evidenceFile --revision $analyzedRevision --organization $sonarOrganization --project $sonarProjectKey
node --import tsx src/quality/cli.ts inspect --revision $analyzedRevision
node --import tsx src/campaign/cli.ts inspect --campaign $campaignId
node --import tsx src/dashboard/server.ts --detection $detectionId
```

Set the import arguments independently from the input JSON. The import rejects project/revision
mismatches, malformed input, and analyses over 90 days old; rejected imports never replace an earlier
accepted record. Valid evidence is stored as a local revision-specific sidecar in the ignored runtime
folder. Campaign reports and the on-screen, printable, and JSON Morning Dossier revalidate it at read
time and show unavailable, malformed, mismatched, or stale data without treating it as a passing gate.
The Dossier labels manual evidence as not independently authenticated. SonarQube repository quality
and verification of an unapplied candidate are separate evidence.

### Omega release-review triage

After importing a real gate with an analysis-specific `referenceUrl`, run:

```powershell
node --import tsx src/quality/cli.ts review --revision $analyzedRevision --organization $sonarOrganization --project $sonarProjectKey
```

Omega reads the revision-bound local import and records one durable SQLite handoff in the ignored
runtime directory. `OK` queues human release review (exit 0); other gates, missing or stale evidence,
and binding failures record a hold (exit 2). Exit 1 means the command could not record a decision.
The JSON receipt includes the action, analysis ID and Omega trace ID. Re-running the same inputs and
validated evidence returns the original receipt rather than adding another queue entry. Older entries
are historical receipts, not current approval; re-evaluate before any release decision.

The import is operator-attested, not independently authenticated by Omega. The workflow makes no
network or model requests and does not approve, release, push, or modify a SonarQube result.
See the [fresh-checkout demo and negative control](docs/DEMO.md#sonarqube-driven-omega-review)
and the [sanitized decision export](docs/sonar-review-evidence.json).

## Night Watch Mode (Phase 9)

The review-gated 3B integration is opt-in through `Config.local3b` on an offline watch. It adds a
calendar task at minute 80 without moving the minute-375 Dossier. Each watch owns a separate calendar
ledger. It reconciles committed decisions before dispatch, never retries a held turn, and continues
independent work if the calendar task is blocked. The Dossier records the local receipts and the
separate calendar oracle verdict; it does not count them as hosted usage or certify endurance.

On an explicitly approved Windows x64 overnight run, add `--local-3b` to `start` and to any `resume`
that should admit local turns. Do not combine it with hosted options. Close desktop Ollama first. The
CLI uses the SHA-256-pinned portable Ollama 0.40.25 from the sibling `ollama-local/v0.40.25/` directory
and the already-installed `%USERPROFILE%/.ollama/models` 3B manifest and blobs. It downloads nothing.
It starts its own cloud-disabled loopback daemon per admitted turn and checks listener ownership.
It requires 6 GiB free before inference and stops the owned process tree below 2 GiB. Failed or held
turns are not replayed. Rehearsals require injected mock transport and cannot use the overnight CLI flag.

Use Node 22.18+ and a clean checkout containing Phase 9. The native Git reader binds each watch and
child campaign to the exact revision. The watch is a foreground service; keep its process and machine
running. A completed watch cannot be restarted. Use a new public slug for a different watch.

```powershell
$env:TSX_DISABLE_CACHE = '1'
$gitExe = (Get-Command git -CommandType Application | Select-Object -First 1).Source
$revision = git rev-parse HEAD

# Short offline rehearsal. It never qualifies as an endurance run.
node --import tsx src/night-watch/cli.ts start --mode rehearsal --revision $revision --label rehearsal-01 --git-exe $gitExe

# Real wall-clock schedule, with no live provider by default. Run only when ready.
node --import tsx src/night-watch/cli.ts start --mode overnight --revision $revision --label overnight-01 --git-exe $gitExe

# Use the full watch ID printed at launch.
node --import tsx src/night-watch/cli.ts inspect --watch $watchId
node --import tsx src/night-watch/cli.ts resume --watch $watchId --git-exe $gitExe
node --import tsx src/night-watch/cli.ts export --watch $watchId
node --import tsx src/dashboard/server.ts --detection $detectionId --watch $watchId
```

For the dashboard, choose a detection ID at the watch revision; completed detection IDs appear in
`investigations[].detection` in the report. The export writes `events.jsonl` and `morning-dossier.json`
under `runs/night-watch-<id>/` only when requested, without overwriting an existing export. Raw exports
remain Git-ignored; only the two explicitly reviewed [submission logs](docs/NIGHT-SHIFT.md#evidence-at-a-glance)
are tracked under `runs/`. Review any export for identifiers, timestamps, and imported
project metadata. If publication is explicitly approved, stage only the selected files, never the
whole `runs/` directory:

```powershell
git add -f -- "runs/night-watch-$watchId/events.jsonl" "runs/night-watch-$watchId/morning-dossier.json"
git diff --cached --name-only
```

The durable SQLite ledger is authoritative; its sanitized JSONL materialization is kept in
`.chronoguard-runtime/` and is not a submission artifact.

The real schedule starts tasks at 0, 50, 105, 165, 220, 280, 335, 365 and 375 minutes. The first seven
use separate UTC/calendar windows for the baseline, month-end, leap/year boundary, DST/timezones,
expiry, additional scenarios, and repair-eligible campaign. All use the existing bounded generator;
focused windows still include its controls. Distinct-input totals ignore seed-derived IDs. Completed
child work, including an existing matching detection, is reused and labeled in the receipts. The last
two tasks review revision-bound repository quality evidence and consolidate the Morning Dossier.
A deadline controls admission and skips a missed investigation rather than fabricating work; a task
already in flight can finish late. An interrupted watch can be resumed explicitly, but no OS service
or automatic process relaunch is installed.

Each campaign runs real Omega checkpointed workflows. The watch's separate SQLite schedule ledger
commits ownership, task state, retry times and event records. The watch reconciles completed campaigns
before retrying and shares the recovery supervisor's child leases, including its unconfirmed termination
block. Watch tasks have at most three launches with persisted backoff. SIGINT/SIGTERM requests a drain;
waiting is cancellable, and existing child work can finish at its next supported boundary. A hard exit
leaves unobserved time, not inferred activity. Reports separate active, scheduled/backoff waiting,
coordination and unobserved time. The longest observed session is not proof of machine uptime or
hackathon acceptance. No six-hour qualification is claimed; organizer clarification on waiting is pending.

Live repair is enabled only on overnight launch with `--authorize-live --request-budget N --tirion-exe
PATH --tirion-workspace EMPTY_DIR` (optionally `--tirion-home PATH`). Live resume needs explicit
reauthorization and the native inputs; it cannot reset the budget. Only one child campaign may use the
provider, so its existing durable ledger is the watch-wide budget. If authorization is unavailable or
an orphaned live stage has unconfirmed termination, no new provider calls are made and the remaining
offline work is reported. The budget counts headless Tirion invocations reserved before dispatch, not
individual model calls: each invocation may make up to five model requests. A confirmed whole-job
timeout consumes its invocation; an unconfirmed exit holds further live dispatch and may still have
reached the provider. Neither recovery nor accounting guarantees exactly-once execution. No patch is applied. Authentication is the only
supported restricted verification, and SonarQube evidence remains a manually imported repository gate.

## License

ChronoGuard code and assets are MIT-licensed; see [LICENSE](LICENSE). Dependencies retain their own licenses and notices. The historical Omega starter is not distributed here.

The public history preserves development milestones with sanitized trees. Existing run receipts and Sonar evidence stay bound to their original revisions; they do not certify this publication revision.
