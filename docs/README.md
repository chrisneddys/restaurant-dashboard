# Docs

Start with the root files: [`README.md`](../README.md) for what the project is,
[`CLAUDE.md`](../CLAUDE.md) for the working rules and the verification gate,
[`DESIGN.md`](../DESIGN.md) for the Counter design system, and
[`SECURITY.md`](../SECURITY.md) for reporting a vulnerability.

## In this folder

| Doc | What it covers |
| --- | --- |
| [`product.md`](product.md) | Who the dashboard is for, what it is meant to do, and the design principles behind it |
| [`query-rules.md`](query-rules.md) | Rules for any new or changed query, loader, adapter, bulk write or background call. Read it before touching one |
| [`refactor-playbook.md`](refactor-playbook.md) | How to split a file over 400 lines without breaking the phone pages or server actions |
| [`dev-database.md`](dev-database.md) | The dev database, how to fill it with real data, and why an empty one gives misleading results |
| [`backup-and-restore.md`](backup-and-restore.md) | The nightly `pg_dump` to R2, and how to restore and test it |
| [`deployment.md`](deployment.md) | Deploying to Vercel: environment variables and auth setup |
| [`harri-api-notes.md`](harri-api-notes.md) | Reverse-engineered notes on the Harri (LiveWire) labor API |
| [`ask-baseline.md`](ask-baseline.md) | What an Ask (chat) answer costs and how accurate it is, measured |
| [`backlog-mapping.md`](backlog-mapping.md) | Inventory and ML roadmap feature IDs mapped to GitHub issues and milestones |
| [`invoices.md`](invoices.md) | Invoice 2026-001 for the dashboard's engineering work |
| [`design.json`](design.json) | Design tokens exported 2026-04-27 from the pre-Counter design system, kept for reference |
| [`counter/`](counter/) | Counter rebuild records: the [design-system spec](counter/design-system-spec.md), the [prototype](counter/counter-prototype.html) every page is measured against, browser verification notes, spikes, and the deferred dependency upgrades |
| [`counter/fidelity/`](counter/fidelity/README.md) | The fidelity gate, with one generated report per page (`npm run fidelity:report`) |
| [`counter/measurements/`](counter/measurements/) | Per-page measurements of the prototype against the live page, cited by the adapters |
| [`screenshots/`](screenshots/) | Screenshots used by the root README (`npm run shots:readme`) |

## Scripts

`scripts/` is grouped by job. Most scripts are run with `npx tsx scripts/<folder>/<file>.ts`,
and the module comment at the top of each one says what it does and how to run it.

| Folder | What is in it |
| --- | --- |
| `lint/` | Build-time checks: Counter rules (`npm run tokens`), page layout, bundle budget, branch drift, and the guard that stops `db:reset` running against a non-local database |
| `sync/` | Otter and Harri syncs, the Otter order-details drain, and token refresh and heartbeat jobs (most run from workflows) |
| `cron/` | Workflow support: the COGS sweep, the usage roll-up, `run-as-job`, and the failure and recovery reporters |
| `backfill/` | One-time and repeatable backfills (Otter, Harri, COGS, invoices, embeddings, forecasts) |
| `seed/` | Store, brand and recipe seeding, geocoding, and a demo week for the dev database |
| `audit/` | Read-only audits and reconciliations |
| `maintenance/` | Data repairs and reprocessing for invoices, SKUs and canonical ingredient costs. Dry-run by default |
| `perf/` | Route timing, query counts and phone navigation measurements |
| `shots/` | Screenshot helpers and the fidelity report renderer |
| `smoke/` | Live smoke tests for R2, the vector database, and Ask's answer block |
| `eval-chat/`, `eval-llm/`, `eval-ingredient-match/` | Model evaluation harnesses and their recorded runs |
| `harri-rotation/` | systemd units and notes for the machine that rotates the Harri token |
| `lib/` | Shared helpers for the scripts |

Three files stay at the top level: `rotate-harri-token.sh` and `refresh-harri-jwt.ts`, because the
rotation machine's systemd unit runs the shell script by absolute path, and `tizen-player.ts`,
which `tizen-app/build.sh` runs.

## Scheduled workflows

All times are UTC, read from each workflow's `cron:` line. GitHub often fires schedules late on this
repo, so `sync-ticker.yml` dispatches the time-sensitive jobs itself and several schedules below are
backups for it. Every scheduled job can also be run by hand from the Actions tab.

| Workflow | What it does | Schedule (`cron`, UTC) |
| --- | --- | --- |
| `sync-ticker.yml` | Dispatches the store-check, Otter, invoice, COGS-sweep and staleness jobs on time, then dispatches its own next run | `23 */3 * * *`, every 3 hours, to restart the chain if it breaks |
| `checks-cron.yml` | Puts missed and late store checks on Needs you | `*/30 * * * *`, every 30 minutes |
| `otter-hourly-sync.yml` | Hourly Otter sales for "Service by the hour", then the usage roll-up | `0 18,20,22,0,2,4,6,8,10 * * *`, every 2 hours during trading |
| `otter-sync.yml` | Daily Otter metrics, one job per store (backup for the ticker) | `15 10 * * *`, daily 10:15 |
| `otter-orders-sync.yml` | Otter order headers and details (backup for the ticker) | `15 10 * * *`, daily 10:15 |
| `otter-drain.yml` | Drains the backlog of orders still missing details | `15 9 * * 1`, Mondays 09:15 |
| `refresh-otter-jwt.yml` | Refreshes the Otter token and pushes it to Vercel and GitHub | `0 0 * * *`, daily 00:00 |
| `harri-sync.yml` | Harri labor for the trailing 3 days, every active brand | `15 */4 * * *`, every 4 hours |
| `harri-employees-cron.yml` | Refreshes the Harri staff roster (store-check PINs come from it) | `0 7 * * 1`, Mondays 07:00 |
| `harri-jwt-heartbeat.yml` | Checks the Harri token still works and opens an incident if not | `0 8 * * *`, daily 08:00 |
| `invoices-sync.yml` | Pulls new vendor invoices from email (backup for the ticker) | `0 2,14,20 * * *`, three times a day |
| `cogs-sweep.yml` | Recomputes COGS for the last 3 days | `30 23,11 * * *`, 11:30 and 23:30 |
| `cogs-refresh.yml` | Recomputes COGS for the last 30 days | `0 7 * * 1`, Mondays 07:00 |
| `cogs-audit.yml` | Reports store-days with sales but no COGS rows | `30 7 * * *`, daily 07:30 |
| `staleness-check.yml` | Flags scheduled jobs that are overdue | `40 */2 * * *`, every 2 hours |
| `retention.yml` | Trims audit and forecast tables past their retention window | `30 8 * * *`, daily 08:30 |
| `db-backup.yml` | Nightly `pg_dump` of production to R2, newest 30 kept | `10 9 * * *`, daily 09:10 |
| `db-snapshot.yml` | Records database size and the largest tables | `0 4 * * *`, daily 04:00 |
| `r2-snapshot.yml` | Records R2 bucket size for the monitoring page | `0 4 * * *`, daily 04:00 |
| `external-signals-sync.yml` | Refreshes weather and local-event signals for the ML models | `0 6 * * *`, daily 06:00 |
| `ml-nightly.yml` | Trains the per-store revenue models and writes 14-day forecasts | `0 10 * * *`, daily 10:00 |
| `ml-operator-gate-check.yml` | Runs the ML validation gate | `0 14 * * *`, daily 14:00 |

Not scheduled: `ci.yml` (the gate, on pushes and PRs), `bundle-budget.yml` (per-route bundle sizes,
on pushes and PRs), `llm-eval.yml` (the paid model eval, on PRs that touch prompts or model code)
and `harri-recaptcha-probe.yml` (manual research spike).
