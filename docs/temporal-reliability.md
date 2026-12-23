# Morning Dossier: 30 temporal defect investigations

The December 2026 campaign verified **30 source-backed synthetic reproductions** across calendar arithmetic (6), recurring billing (4), scheduling (6), timezones (7), and date parsing (7). The count is by distinct failure mechanism, not by URL or vector. Omega ran deterministic local checks: expected UTC instants, dates, outcomes or counts were specified separately from the implementations being checked. The ISO-week sweep uses an independent Gregorian-cycle enumeration. A passing result verifies the fixture's contract, not an upstream binary, deployed correction, or model-backed investigation.

## Reproduce without historical data

Run from the repository root with the project dependencies installed. In a fresh checkout, reproduce the six earlier cases before running the 24-case manifest. These PowerShell commands select the known synthetic seed label and use the IDs returned by the workflows; they do not require a copy of any private ledger.

```powershell
$expanded = node --import tsx src/mission/iso-week-cli.ts --expanded --label temporal-review-01 | ConvertFrom-Json
$lordHowe = node --import tsx src/mission/iso-week-cli.ts --follow-up $expanded.id | ConvertFrom-Json
node --import tsx src/mission/iso-week-cli.ts --follow-up $lordHowe.id
node --import tsx src/mission/temporal-backlog-cli.ts
node --import tsx src/mission/temporal-backlog-cli.ts --status
```

Run each command only after the previous command succeeds. If the prerequisites are absent, the selector runs only the 24 manifest cases and lists the missing earlier evidence. `--status` is read-only. The selector skips completed records and advances to the next eligible case; it does not bypass busy or exhausted runs. Use the same label or parent with `--resume` for an interrupted prerequisite once the worker stops. To inspect a reproduced run, pass its ID to `node --import tsx src/dashboard/server.ts --iso-week INVESTIGATION_ID` and use the loopback URL it reports.

The publication audit read 27 local Omega records (54 stages) covering all 30 cases, checked their final state, and compared the stage data to the current fixture results. Raw ledgers, local execution timestamps, checkpoint IDs and trace IDs are intentionally not distributed. Newly reproduced runs generate their own checkpoint and trace IDs. This document is an edited summary, not a live receipt view or an authenticated attestation.

## Prior six cases

| Source | Failure and verified correction |
| --- | --- |
| [OpenMeter #3224](https://github.com/openmeterio/openmeter/pull/3224); [Stripe billing-cycle contract](https://docs.stripe.com/billing/subscriptions/billing-cycle) | A clamped February renewal becomes March's anchor. Retain the original day and clamp each target month independently. |
| [Flexprice #2671](https://github.com/flexprice/flexprice/pull/2671); [Go calendar arithmetic](https://pkg.go.dev/time#Time.AddDate) | Fixed elapsed days shift a local expiry across DST. Reusing the starting offset also failed the New York spring case; resolve the target offset instead. This fixture rejects missing or ambiguous target times. |
| [Flexprice #2671](https://github.com/flexprice/flexprice/pull/2671); [billing timezone context #2043](https://github.com/flexprice/flexprice/pull/2043) | Starting calendar-month arithmetic from the UTC date yields an early Kolkata expiry. Use the civil date in the account zone. This is distinct from the elapsed-day DST case and does not exercise authentication. |
| [pandas #60885 and CPython #90750](iso-week-investigation.md) | The parser rolls a nonexistent week into the next ISO year. Validate the computed Monday against the next ISO year's first week. Both reports count once; the related DuckDB labeling bug is not another count. |
| [cron-parser #488](https://github.com/harrisiirak/cron-parser/issues/488) | A Lord Howe 30-minute forward jump drops six valid five-minute occurrences. Match remaining local minutes on the UTC timeline without discarding the entire hour. **1 → 0** mismatches over 4 vectors. |
| [node-cron #1102](https://github.com/kelektiv/node-cron/issues/1102); [upstream fix #1105](https://github.com/kelektiv/node-cron/pull/1105) | Daily jobs run early and twice. The exact-only draft dropped the nonexistent `02:15` label; emit it once at the crossing, and otherwise match exactly. **3 → 0** over 8. |

The first four cases share a workflow: **2,316 → 0** mismatches over **148,425** inputs (148,400 ISO inputs and 25 additional vectors). A focused recovery test killed a worker after a baseline commit; the replacement retained that checkpoint and did not rerun the baseline. That is evidence of local checkpoint recovery, not an unattended online campaign.

## 24 per-case runs

The following rejected drafts were evaluated against the same independent expected results as the refined candidates. Each candidate finished with zero mismatches. Baseline totals include adjacent test vectors; not every baseline mismatch is claimed to appear verbatim in the source. For entries with two distinct citation URLs, the manifest's `retrievedAt` and `sha256` identify the recorded response bytes from the `issue` URL only; `documentation` is a supporting citation. The fixture oracle fingerprint covers local inputs and expected and reported values, not upstream response contents.

| Source / case | Rejected draft → refined correction | Baseline → final / vectors |
| --- | --- | --- |
| [Kill Bill #127](https://github.com/killbill/killbill/issues/127), stale short-month invoice end | Copying day 31 rolls April into May. Clamp the configured anchor to the target month's end. Unlike OpenMeter, the failing path is the end-date guard, not propagation of an anchor to the next iteration. | 2 → 0 / 5 |
| [date-fns #4480](https://github.com/date-fns/date-fns/issues/4480), offset overflow | Checking hours and minutes still accepts `+05:00:99`. Validate all components before conversion. [date-fns #4478](https://github.com/date-fns/date-fns/issues/4478) and [CPython #126883](https://github.com/python/cpython/issues/126883) are overlapping evidence, not extra cases. | 4 → 0 / 9 |
| [date-fns #4294](https://github.com/date-fns/date-fns/pull/4294), unfinished month | Comparing anniversary dates alone still yields negative remainder components. Compare full anniversary instants. Related month-difference variants in #4452 were not counted separately. | 2 → 0 / 6 |
| [node-cron #1087](https://github.com/kelektiv/node-cron/issues/1087#issuecomment-5981786081), previous fold alias returned as next | Dropping the first alias misses `06:30Z` after `06:00Z`. Choose the first UTC alias strictly after the cursor. | 4 → 0 / 6 |
| [date-fns #4452 §B](https://github.com/date-fns/date-fns/issues/4452), year-zero leap day | Shifting low years into the 2000s breaks the year 99/100 boundary. Set the civil year, month and day together without the 1900 remapping. | 2 → 0 / 6 |
| [date-fns #4452 §D2](https://github.com/date-fns/date-fns/issues/4452), valid negative sub-hour offset | Fixing minutes still loses the sign of `-00:00:30`. Apply the sign to the combined magnitude. This is not acceptance of invalid components. | 3 → 0 / 7 |
| [date-fns #4452 §C3](https://github.com/date-fns/date-fns/issues/4452), reversed minute interval | Rounding the endpoints moves `10:00:30` to `10:01`. Floor both before enumerating starts, then reverse the list. | 2 → 0 / 5 |
| [date-fns #4452 §C1](https://github.com/date-fns/date-fns/issues/4452), non-progressing fractional step | Rejecting only positive subunit steps misses `-0.5`. Check the absolute step; detect non-progress without reproducing a hang. | 2 → 0 / 6 |
| [date-fns #4452 §D3](https://github.com/date-fns/date-fns/issues/4452), invalid zoned-date formatting | Checking input `NaN` misses infinity and finite out-of-range inputs. Validate the constructed date before formatting. | 3 → 0 / 5 |
| [CPython #115783](https://github.com/python/cpython/issues/115783), mixed ISO syntax | Matching the date and time shapes still accepts an extended string with `-0800`. Enforce one shape including the offset for this strict profile; do not imply every ISO parser has that policy. | 4 → 0 / 8 |
| [Lago #7049](https://github.com/getlago/lago-api/pull/7049), trial and renewal charge twice | Checking just the trial day misses a run-day renewal. Check for a recurring invoice across the inclusive customer-date range. | 2 → 0 / 6 |
| [Kill Bill #1966](https://github.com/killbill/killbill/issues/1966), invoice-item starts disagree | Reusing a winter offset misdates a July usage item. Project both item starts in the account zone. | 3 → 0 / 5 |
| [date-fns #4452 §C4](https://github.com/date-fns/date-fns/issues/4452), Santiago month starts | One initial offset still shifts September. Select each month's first day before resolving midnight against its zone rules. | 1 → 0 / 4 |
| [Day.js #1923](https://github.com/iamkun/dayjs/issues/1923), fractional-second scale | Fixing only `.5` leaves `.06` at 6 ms. Right-pad to millisecond precision and truncate any excess. Offset-free inputs use an explicit UTC fixture default. | 2 → 0 / 7 |
| [Luxon #892](https://github.com/moment/luxon/issues/892), ordinal date loses its offset | Fixing only `+09:00` still overrides `+0600`. Honor both explicit offsets; apply the fallback only when absent. | 4 → 0 / 7 |
| [Day.js #1373](https://github.com/iamkun/dayjs/issues/1373), Korean meridiem | Adding twelve makes noon `24:00`. Handle both 12-hour boundaries before applying the locale marker. | 3 → 0 / 7 |
| [OpenClaw #195908](https://github.com/openclaw/openclaw/pull/195908), backward leap-day lookup | Catching without continuing drops the actual previous run. Skip invalid calendar years within a bounded lookup. The source is a proposed upstream fix, not a release. | 4 → 0 / 6 |
| [pandas #65712](https://github.com/pandas-dev/pandas/issues/65712), future transition cache horizon | Extending a fixed cutoff still fails a 2300 case. Resolve extrapolated rules instead of retaining the winter hour; this is not a prediction of future policy. | 3 → 0 / 5 |
| [pandas #66697](https://github.com/pandas-dev/pandas/issues/66697), shifted wall time wraps int64 | Checking the shifted wall value misses an overflow in the UTC conversion. Check both operations, including the reserved minimum. The historical reported time is compared in UTC. | 3 → 0 / 5 |
| [pandas #67826](https://github.com/pandas-dev/pandas/pull/67826), historical cache sentinel wraps | Dropping the early entry loses its offset. Preserve the leading offset and omit the unsortable timestamp. This tests cache construction, not user-supplied wall-time arithmetic. | 3 → 0 / 4 |
| [Iceberg Go #1586](https://github.com/apache/iceberg-go/pull/1586), pre-epoch unit conversion | Float floor rounds at int64 max. Use signed integer floor; MessagePack #662 was not counted again. | 3 → 0 / 7 |
| [InfluxDB Python #649](https://github.com/influxdata/influxdb-python/issues/649), wire-time precision | Fixing only nanosecond output still loses precision in microseconds. Avoid converting to float at every tested precision. Unlike Iceberg, the reported positive timestamp changes even with no unit conversion. | 3 → 0 / 5 |
| [Kubernetes #119137](https://github.com/kubernetes/kubernetes/pull/119137), irregular catch-up | Checking hours but not weekdays still returns Sunday. Enumerate actual UTC schedule slots rather than extrapolating an interval. | 3 → 0 / 5 |
| [Go #12919](https://github.com/golang/go/issues/12919), compact-hour greediness | Bounding the hour fixes `618 AM` but still consumes `11` in `118 PM`. Reserve the two minute digits for this compact layout. | 4 → 0 / 7 |

## Scope and exclusions

The date-fns multi-case report is provisional and covers multiple separately modeled mechanisms. A deferred, blocked, or under-specified source was not treated as a verified fixture. The campaigns did not execute code from cited pages. The backlog runner is offline and the dashboard is read-only on loopback. No permission, sandbox, hold, credential, or budget change is required or performed. No upstream code or local runtime ledger was included in this publication candidate.
