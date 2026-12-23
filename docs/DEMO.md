# ChronoGuard — three-minute Night Shift demo

**Pitch:** Turn a clock-change defect into a repeatable case, reject a plausible correction with a specific counterexample, and show how a replacement worker resumes without repeating committed work.

**Before recording:** Follow the [fresh-checkout dashboard commands](../README.md#fresh-checkout-headquarters-and-the-30-fixture-archive). Start at headquarters, open **Temporal campaign** from the index, then select **A daily job runs early or twice across clock changes**. Prepare the controlled recovery test and the [historical public Actions run](https://github.com/DivyanshiA3011/chronoguard/actions/runs/51266329347). Use a bounded capture area or crop private machine paths, approval cards and account information. Label prerecorded test output as such; do not imply the overnight watch or the 30-case run occurred during the video.

| Time | Show and say |
| --- | --- |
| 0:00–0:30 | **Tirion:** Show the task and a sanitized excerpt of the research-to-verification sequence. “Tirion coordinated the investigation and tracked evidence. The 30-case verification ran locally and deterministically through Omega; this was not 30 live model runs.” |
| 0:30–1:15 | **Counterexample:** Show baseline **3/8 mismatches** in the Lord Howe daily dashboard. Point to `02:15`: matching only exact labels dropped the job altogether. The refined rule emits once at the transition and preserves ordinary matches; show **0/8 mismatches**. |
| 1:15–1:55 | **Omega recovery:** Show the separate test receipt: deliberate `SIGKILL`, baseline checkpoint retained, candidate runs on restart, `replayedBaseline: false`. “This was a controlled recovery test. The dashboard reads a closed ledger; it does not run repairs.” |
| 1:55–2:30 | **Night Watch:** Show the sanitized historical [Morning Dossier](NIGHT-SHIFT.md), not the fresh checkout’s Night Watch tab. If you have the separate saved model receipts, show **Recorded agent results** and label that scope explicitly. “Ten scheduled tasks finished. The watch recorded 66.497 seconds active and over six hours waiting. Its local reviewer proposed rollover and the oracle rejected it. That is not an endurance qualification or a verified repair.” |
| 2:30–3:00 | **Historical published proof:** Show both green Actions jobs and the SonarQube gate for that same historical revision, **83.1%** coverage versus **80%** required on new code. “The gate measures repository quality. Fixture checks verify only their modeled behavior; no repair was deployed.” |

Review any recorded footage for account details, paths, private notifications, runtime identifiers and tokens before submitting. The package contains an outline, not a recorded video. See the [Morning Dossier](NIGHT-SHIFT.md) for evidence and exclusions.

## SonarQube-driven Omega review

The [sanitized export](sonar-review-evidence.json) comes from two recorded Omega runs. The positive run used a real SonarQube `OK` gate for the previously published revision `43cc88c`, not the revision that adds this workflow. The import is **operator-attested**: Omega validates its binding and freshness but does not independently authenticate it. The negative control changes the requested project key, not the imported evidence. It demonstrates a binding rejection, not a SonarQube gate failure.

Replay in a clean checkout with Node 24 and PowerShell. The commands use only the checked-in public projection, not the original runtime. If the analysis has aged past the 90-day limit, use a new revision-bound import as described in the README; do not change the historical timestamp.

```powershell
npm ci --ignore-scripts
$demo = Get-Content -Raw docs/sonar-review-evidence.json | ConvertFrom-Json
$gate = $demo.decisions[0]
$organization = 'codergirl-30'
$project = 'Codergirl-30_chronoguard'
$evidenceFile = Join-Path $PWD 'sonar-review-input.local.json'
if (Test-Path $evidenceFile) { throw 'Import file already exists' }
@{
  schemaVersion = 1; organization = $organization; projectKey = $project
  revision = $demo.revision; analysisId = $gate.analysisId; analyzedAt = $gate.analyzedAt
  qualityGate = $gate.gate; metrics = @{}; referenceUrl = $gate.referenceUrl
} | ConvertTo-Json | Set-Content -Encoding ascii $evidenceFile
node --import tsx src/quality/cli.ts import --file $evidenceFile --revision $demo.revision --organization $organization --project $project
if ($LASTEXITCODE -ne 0) { throw 'SonarQube evidence was not accepted' }
node --import tsx src/quality/cli.ts review --revision $demo.revision --organization $organization --project $project
if ($LASTEXITCODE -ne 0) { throw 'Expected a review handoff' }
node --import tsx src/quality/cli.ts review --revision $demo.revision --organization $organization --project intentional-binding-control
if ($LASTEXITCODE -ne 2) { throw 'Expected a binding hold' }
Remove-Item -LiteralPath $evidenceFile
```

The valid run writes `queue-human-release-review` (`gate-passed`); the negative control writes `hold-release-review` (`evidence-binding`). Both decisions stay local, with `releaseAuthorized: false`. Replay generates its own trace IDs, which the public export omits along with runtime IDs, paths, and raw records.
