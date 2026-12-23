# Final Morning Dossier — Night Shift

ChronoGuard reproduces temporal software defects in synthetic fixtures, checks corrections against separately specified expectations, and persists the results through Omega. Tirion coordinated research, reviewed corrections and ran validation; the local dashboard reads the finished evidence. No repair was deployed.

## Evidence at a glance

| Evidence | Result |
| --- | --- |
| [Overnight watch log](../runs/night-shift-watch.jsonl), Dec 21 UTC, revision `029d6107cd84f5bd48e8b6cc32d41dffcecee008` | 10 scheduled tasks completed; one recorded owner; elapsed **6 h 15 min 0.086 s**, of which **66.497 s active**, **6 h 13 min 53.077 s waiting**, **0.512 s coordination**, **0 s unobserved**. The log reports scheduler observations, not independent uptime or operator non-intervention. |
| Local agent handoff within that watch | Two committed local turns: investigator **9.293 s**, reviewer **14.766 s**. These are part of watch active time, not added to it. The investigator chose the non-leap-century probe. The reviewer proposed rollover; the oracle **rejected** it (62 mismatches in 602 cases). The parent reconciled the child; this is not a crash or a passing repair. Zero hosted repair reservations. |
| [Campaign log](../runs/night-shift-campaign-reviewed.jsonl) and [30-case source ledger](temporal-reliability.md) | 30 distinct fixtures verified across 27 workflows; includes rejected drafts and their counterexamples. Research and correction were interactive; Omega’s checks were deterministic, not model turns. Stage timestamps and Tirion’s **1,246 s goal-accounted** figure do not provide a campaign-wide active/wait split. Missing intervals are not inferred. |
| Separate crash drill | A test terminates a worker after a committed stage and verifies that a replacement resumes without replay. The replay passed three recovery tests, including an interruption after candidate commit. This is an intentional test intervention, not a historical overnight failure. |
| [GitHub Actions](https://github.com/DivyanshiA3011/chronoguard/actions/runs/51266329347) for `4b04a5490659fa19d3a75224add8f57196d6e889` | Regression and Sonar jobs passed. SonarQube analysis `ac1611b9-5b23-4f93-ae39-b3a920752383` matched that SHA and passed its gate: **83.1% overall and new-code coverage**, 80% new-code threshold; 82.6% line and 84.1% branch coverage. This is repository quality evidence, not a fixture verdict. |

The watch was largely scheduled waiting. There is **no claim of six hours of active AI work, six-hour unattended qualification, or organizer acceptance**. The export was manually requested after the watch; the retained material cannot prove absence of other operator actions. The public JSONL files omit raw traces, local receipt IDs, private paths, prompts, credentials, SQLite records, and private infrastructure. Timestamps are UTC. The watch row labeled `other-recorded-event` at 16:49:30.918 UTC is the local calendar handoff, not an interruption. The logs are allowlisted projections, not raw or independently authenticated transcripts. Only the two sanitized JSONL files linked above are public. The exact submission files were checked for valid relative links, timestamp order, watch interval totals, all 27 campaign workflow receipts, and private data.

## Reproduce the 30-case campaign

Use a fresh checkout of revision `4b04a5490659fa19d3a75224add8f57196d6e889`, Node 24 and npm. Run from its repository root in PowerShell. Stop on any command failure; the prior-case label is fixed so the backlog can locate it. Do not delete an existing ledger or replay an interrupted run with a new ID.

```powershell
npm ci --ignore-scripts
$env:TSX_DISABLE_CACHE = '1'
$expanded = node --import tsx src/mission/iso-week-cli.ts --expanded --label temporal-review-01 | ConvertFrom-Json
$lordHowe = node --import tsx src/mission/iso-week-cli.ts --follow-up $expanded.id | ConvertFrom-Json
$daily = node --import tsx src/mission/iso-week-cli.ts --follow-up $lordHowe.id | ConvertFrom-Json
node --import tsx src/mission/temporal-backlog-cli.ts
node --import tsx --test --test-name-pattern='committed candidate|Omega resumes' tests/mission/iso-week.test.ts
node --import tsx src/dashboard/server.ts --iso-week $daily.id
```

The backlog should report `counted:30`, `remaining:0`; `newlyVerified:24` is expected on the first run because six cases are already represented by the three prerequisite workflows. Open the printed loopback address. The Lord Howe daily view should show three baseline mismatches, zero final mismatches across eight inputs, and the rejected exact-only candidate for the nonexistent `02:15` label. For the short independent scheduler rehearsal, use [README setup](../README.md#start-here-offline-night-watch-rehearsal). Neither demo command starts an overnight schedule or contacts a model provider.

### Replay verification

The replay was run from a clean archive of tracked files at the exact public SHA, with no copied runtime or dependencies. `npm ci --ignore-scripts` installed the locked dependencies. The campaign reached 30/30, all three scoped recovery tests passed, and a managed Chromium screenshot plus accessibility inspection confirmed the completed Lord Howe page, baseline and candidate sections, counterexample and source links. A sandbox-blocked Git clone was not escalated; a Git-backed watch rehearsal was not rerun. The screenshot is review evidence, not an included publication file. See the [recording outline](DEMO.md) for a three-minute presentation.
