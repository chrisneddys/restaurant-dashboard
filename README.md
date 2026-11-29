<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/hero-dark.svg">
  <img src=".github/assets/hero-light.svg" alt="Restaurant Dashboard: sales, costs, labor and forecasts for every store, in production at Chris N Eddy's, Los Angeles" width="100%">
</picture>

<p align="center">
  <a href="https://github.com/vanyanv/restaurant-dashboard/actions/workflows/ci.yml"><img src="https://github.com/vanyanv/restaurant-dashboard/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-informational" alt="MIT license"></a>
</p>

Restaurant Dashboard is the operating dashboard for [Chris N Eddy's](https://www.chrisneddys.com), a multi-store restaurant in Los Angeles. It pulls sales from Otter, labor from Harri, and vendor invoices from the company mailbox into one Postgres database. Overnight it forecasts the next two weeks, and in the morning it answers the owner's questions on a desk, on a phone, and on the menu-board TVs in each store. It is a working system for a real business, open-sourced under MIT, and its roadmap follows what the restaurant needs next. It is not a SaaS template.

## What it does

**Money**
- **Overview and analytics.** Gross and net sales, orders and tickets by hour, day and channel (house, DoorDash, Uber Eats, Grubhub), for all stores or one.
- **P&L.** Gross sales down to the bottom line for each store: platform commissions, food cost, labor and fixed costs.
- **COGS.** Recipe-costed food cost, recomputed from invoice prices, with theoretical vs actual.
- **Labor.** Hours and cost from Harri, by position and by week, plus time-clock alerts.

**Planning**
- **The week ahead.** Nightly forecasts for the next 14 days, ranked by how many dollars each one puts at stake. Each forecast carries a P10–P90 band and a breakdown of what moved it.
- **Needs you.** One inbox for what's out of line: days with unusual sales, menu items selling far above or below normal, labor, refunds, ingredient prices, and missed store checks.
- **Ask.** Questions in plain words, typed or spoken, answered from the store data through about thirty lookup tools. Every dollar figure in an answer is checked against what the lookups returned, and any figure that doesn't match is marked as unchecked.

**Menu, stock and suppliers**
- **Invoices.** Bills arrive by email and are read into line items. An invoice is only marked verified when its lines add up to the printed total. One that doesn't is held, and its prices never reach recipe costs.
- **Ingredients, recipes and vendors.** Invoice lines are matched to canonical ingredients, with price history, price-change emails, and packaging.
- **Inventory.** A guided shelf count on the phone, then a draft order, a waste log and a count report.
- **Menu.** Item profit, product mix, and the catalog.

**In the stores**
- **Store checks.** Crew open a link or scan a QR poster, enter a PIN, and work through the morning and night checklists in English or Spanish, with photos taken from a live camera view. If a check is missed, the owner gets an email.
- **Screens.** Menu boards on Samsung TVs, using a [Tizen app](tizen-app/) or any browser on `/tv`. A TV pairs with a 6-digit code and updates the moment its pictures change. The TV app keeps playing when the internet drops.

**Running the app**
- **Monitoring and Usage.** Job runs, errors, cache, AI spend, model quality, and how much of each outside service the app uses.
- **Developer portal.** A map of every connection and the keys it needs, plus setup steps for a new computer.

The phone app at `/m` covers the same areas with the same tabs, so it is a full version of the dashboard, not a cut-down one.

## How it works

Two drawings, both made from the code: how a request is served, and how data gets into the database before anyone asks for it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/arch-runtime-dark.svg">
  <img src=".github/assets/arch-runtime-light.svg" alt="How a request is served. The desk browser at /dashboard, the phone at /m, crew checklists at /checks/<code> and the TV menu boards (a Samsung Tizen app or /tv) send HTTPS requests to Vercel. src/proxy.ts checks the NextAuth session, sends phones to /m and redirects old paths. Pages are server components: each route has one adapter in src/lib/counter/adapters that streams one promise per section, every query scoped by accountId. Route handlers under /api serve Ask, invoices, TV content, store checks and the CRON_SECRET-signed cron routes. Both use Neon Postgres through Prisma 7, Upstash Redis for cache, rate limits and TV check-ins, and Cloudflare R2 for files. Route handlers call OpenAI, Google Gemini, Resend and the shop site, and Pusher pings a TV when its pictures change." width="100%">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/arch-pipeline-dark.svg">
  <img src=".github/assets/arch-pipeline-light.svg" alt="The background pipeline. GitHub Actions runs 22 scheduled workflows, kept on time by sync-ticker.yml: a nightly pg_dump to Cloudflare R2; Node sync scripts that pull Otter and Harri and write rows to Postgres; the nightly Python job in ml/, which pulls PredictHQ events and Open-Meteo weather, reads history and writes forecasts and anomaly flags back; and curl calls to the app's cron routes, signed with CRON_SECRET. The invoice sync route reads the Microsoft 365 mailbox; OpenAI gpt-4.1-mini reads each invoice first and Gemini 2.5 Flash is the backup and second read." width="100%">
</picture>

- **Pages only read.** GitHub Actions runs 22 scheduled workflows that keep the database current. Each one either calls a cron route protected by `CRON_SECRET` or runs a script, with heavy syncs fanned out one job per store. A page request reads and aggregates rows. It never waits on a third-party API or a model.
- **Forecasts are rows.** The Python pipeline in [`ml/`](ml/) runs nightly. It trains XGBoost models for daily revenue, hourly orders and menu-item demand, adds conformal intervals (MAPIE), reconciles the forecasts across levels, flags days that land outside their own band, and writes everything back to the database. Models are held against a seasonal-naive baseline, and a daily check scores the forecasts against what actually happened. New stores move from `pre_open` to `warming_up` to `ready`, borrowing from an established store's history until they have their own.
- **One tenant boundary.** Every query is scoped by `accountId`. Owners see their own account, and a `DEVELOPER` role sits above `OWNER` for the admin pages.
- **One figure, one function.** A number shown on two pages comes from a single helper in `src/lib/counter/`, and each route has one adapter that streams its sections.

| Service | Used for |
| --- | --- |
| Otter | Sales, orders, menu items and ratings |
| Harri | Labor hours, positions and time-clock alerts |
| Microsoft 365 (Graph) | Reading the invoice mailbox |
| OpenAI | Ask, voice notes, ingredient matching, and the first read of each invoice (`gpt-4.1-mini`) |
| Google Gemini | Fallback and second read for invoices (`gemini-2.5-flash`) |
| PredictHQ · Open-Meteo | Local events and weather for the forecast |
| Neon Postgres | The database |
| Upstash Redis | Cache, rate limits and TV check-ins |
| Cloudflare R2 | Check photos, TV pictures, invoice files and nightly backups |
| Pusher | Telling a TV the moment its pictures change |
| Resend | Missed-check alerts, invites and price-change emails |
| Shop site | Shop orders and refunds, through the site's signed API |
| Vercel · GitHub Actions | Hosting, and every scheduled job |

## Design: Counter

The UI follows a design system called **Counter**. Bricolage Grotesque is used only for page titles and the wordmark, DM Sans tabular figures for every number, and JetBrains Mono for captions and labels. Colours are warm `oklch()` tokens with light and dark themes, and both themes are checked by tests. The rules live in [`DESIGN.md`](DESIGN.md), and `npm run tokens` fails the build when a page breaks them, for example with a colour literal, a generic Tailwind palette class, or a page that imports Prisma directly.

## Tech stack

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/stack-dark.svg">
  <img src=".github/assets/stack-light.svg" alt="The technology stack in six groups: frontend, backend and data, AI, jobs and ML, infrastructure, and quality. The same list is in the table below." width="100%">
</picture>

| Layer | Tools |
| --- | --- |
| App | Next.js 16 (App Router, Turbopack, React Compiler) · React 19 · TypeScript 7 |
| Data | Prisma 7 with `@prisma/adapter-pg` · Postgres with `pgvector` and `pg_trgm` |
| UI | Tailwind CSS 4 · Counter tokens · `@ui-sdk/react` drawers · lucide icons |
| AI | Vercel AI SDK 6 · OpenAI · Google Gemini |
| Auth | NextAuth 4 (credentials, JWT sessions) · Zod 4 for input validation |
| ML | Python 3.12 · XGBoost 2 · scikit-learn · MAPIE · hierarchicalforecast · pandas |
| Tests | Vitest 4 · Testing Library · Playwright with axe · pytest |
| Hosting | Vercel · GitHub Actions · Neon · Upstash · Cloudflare R2 |

## Getting started

You need Node 24 (the version CI uses), Docker or a local Postgres 16 with `pgvector`, and optionally Python 3.12 for the ML pipeline.

```bash
git clone https://github.com/vanyanv/restaurant-dashboard.git
cd restaurant-dashboard
npm install                      # also runs prisma generate

# A local Postgres with pgvector, as CI uses
docker run -d --name rd-postgres -p 5432:5432 \
  -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=restaurant \
  pgvector/pgvector:pg16

cp .env.example .env.local
# In .env.local, uncomment and set:
#   DATABASE_URL=postgres://postgres:postgres@localhost:5432/restaurant
#   NEXTAUTH_SECRET=<output of: openssl rand -base64 32>
#   NEXTAUTH_URL=http://localhost:3000

export DATABASE_URL=postgres://postgres:postgres@localhost:5432/restaurant
npm run db:reset                 # prisma db push + demo seed; refuses any non-local database
npm run dev
```

The seed creates a demo owner with two placeholder stores and prints the login. You don't need any integration keys to run the app locally. Until a source is connected and synced, its pages show empty states.

> [!IMPORTANT]
> Schema changes use `prisma db push` plus a hand-written SQL file in `prisma/manual-migrations/`. Never run `prisma migrate dev`, because it resets the database. Run `npm run db:drift` first. The full rules are in [`CONTRIBUTING.md`](CONTRIBUTING.md).

For the ML pipeline:

```bash
python3.12 -m venv .venv-ml && source .venv-ml/bin/activate
pip install -r ml/requirements.txt
pytest                           # ML tests
python -m ml.run_nightly         # trains and writes forecasts to DATABASE_URL
```

Production setup: [`docs/deployment.md`](docs/deployment.md).

## Quality gate and testing

A change is done when this whole command passes:

```bash
npm test && npm run tokens && npm run readme:check && npm run lint:hooks && npx tsc --noEmit && npm run typecheck:scripts && npm run build
```

| Check | Command | What it covers |
| --- | --- | --- |
| Unit and contract tests | `npm test` | ~500 Vitest files: money math, adapters with Prisma mocked, cron auth, components, both themes |
| Design rules | `npm run tokens` | Counter's lint on every dashboard, phone and component file |
| README and diagrams | `npm run readme:check` | Local links resolve, every service and scheduled workflow is documented, and the stack's versions match `package.json` |
| React rules | `npm run lint:hooks` | Hooks and React Compiler rules, with a warning budget that only goes down |
| Types | `npx tsc --noEmit` · `npm run typecheck:scripts` | The app, plus `scripts/`, which sits outside the main tsconfig |
| Browser tests | `npm run e2e` | Playwright desktop, mobile and crew flows with accessibility sweeps, run against a seeded database |
| Page fidelity | `npm run fidelity -- --grep <pageId>` | One page against its Counter reference, after a visible UI change |
| ML | `pytest` | Training, intervals, reconciliation and gates |

On pull requests that touch code, CI ([`ci.yml`](.github/workflows/ci.yml)) runs every check in the gate except the build, which Vercel does on each deploy. It also runs the ML tests and the browser tests. The browser tests run against a throwaway Postgres and are report-only for now.

## Project structure

<details>
<summary>Top-level layout</summary>

```
src/
  app/
    dashboard/(counter)/   desk pages: one folder per rail destination
    (mobile)/m/            the phone app, same areas and tabs
    checks/[code]/         the crew's store-check page (PIN, no account)
    tv/                    the TV player
    api/                   cron routes, Ask, invoices, screens, telemetry
  lib/
    counter/               shared figures and one adapter per route
    chat/                  Ask: tools, prompt, answer check
    checks/ screens/ ...   feature logic
  components/counter/      Counter components
  styles/counter.css       every colour, size and radius token
prisma/                    schema, seed, manual migrations
ml/                        nightly forecasting and anomaly pipeline (Python)
scripts/                   lint, audits, evals, backfills, maintenance
tests/                     Vitest suites
e2e/                       Playwright suites
tizen-app/                 the Samsung TV app
docs/                      product, invoices, deployment and engineering notes
.github/                   CI and scheduled workflows
```

</details>

## Docs

Start at [`docs/README.md`](docs/README.md). Highlights:

- [`docs/product.md`](docs/product.md): who it is for and what it does
- [`docs/deployment.md`](docs/deployment.md): Vercel, secrets and scheduled jobs
- [`DESIGN.md`](DESIGN.md): the Counter design system

## Contributing, security, license

Issues and pull requests are welcome. Read [`CONTRIBUTING.md`](CONTRIBUTING.md) first: this code runs a live business, so money math needs contract tests and the database has rules. Report vulnerabilities privately to the maintainer, not in a public issue. [`SECURITY.md`](SECURITY.md) describes the app's security model.

[MIT](LICENSE) © Vardan Vanyan
