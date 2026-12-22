# ISO week investigation

ChronoGuard models a public calendar defect in an isolated synthetic reporting-date parser. This investigation uses fixed TypeScript logic and Omega checkpoints, not a live model, generated code, or unattended agent activity.

| Historical issue | Reported behavior | Official contract |
| --- | --- | --- |
| [pandas #60885](https://github.com/pandas-dev/pandas/issues/60885) | `2024-53-1` was accepted and rolled into ISO year 2025. | [pandas ISO calendar docs](https://pandas.pydata.org/pandas-docs/stable/reference/api/pandas.Series.dt.isocalendar.html) define week 1 by the first Thursday. |
| [CPython #90750](https://github.com/python/cpython/issues/90750) | `strptime` in Python 3.10.2 accepted `2021-53-1` and returned January 3, 2022. | [Python `fromisocalendar`](https://docs.python.org/3/library/datetime.html#datetime.date.fromisocalendar) is the inverse of `isocalendar`. |
| [DuckDB #5776](https://github.com/duckdb/duckdb/issues/5776) | A DuckDB 0.6.1 extraction path reported December 31, 2024 as `2024-W53`, not `2025-W01`. | [DuckDB date parts](https://duckdb.org/docs/2.0/sql/functions/datepart) define the ISO year by the Monday of the week containing January 4. |

The legacy fixture maps `2024-W53-1` to `2024-12-30`, in ISO week `2025-W01`. The candidate rejects dates at or after the next ISO year's first Monday while preserving genuine week 53 values. The independent verifier enumerates Gregorian dates and labels them by the Thursday of their week. Omega evaluated 148,400 inputs over ISO years 2000–2399: 146,097 valid dates and 2,303 invalid tuples. The legacy fixture had 2,303 mismatches; the candidate had zero. This is local synthetic evidence, not an upstream-version test or a SonarQube verdict.

## Run and inspect

```powershell
node --import tsx src/mission/iso-week-cli.ts --label week-review
node --import tsx src/dashboard/server.ts --iso-week INVESTIGATION_ID
```

Use the full ID printed by the first command. If a worker is interrupted, run the same first command with `--resume` after the old process stops. The original baseline and citations are retained in the local SQLite ledger. The dashboard reads closed snapshots without running verification, accepting writes, or showing owner PIDs. Reports are not published automatically.

## Reproduce the recovery drill

```powershell
node --import tsx --test tests/mission/iso-week.test.ts
```

The test starts a fresh child and terminates it with `SIGKILL` after the baseline checkpoint is durably committed. A second child resumes that checkpoint, emits only the candidate stage, and makes the final report available to the dashboard. The test checks that the original baseline receipt is unchanged, verifies the independent result, logs a recovery receipt, and removes only its own test database. The workflow itself has no waiting step.
