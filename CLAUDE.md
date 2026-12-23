# Chris Neddy's — Restaurant Dashboard

Multi-store restaurant analytics dashboard. Next.js 16 (App Router, Turbopack), React 19, Prisma 7/Postgres, TanStack Query, shadcn/ui, Tailwind v4, deployed on Vercel.

Note: `next lint` was removed in Next 16. ESLint is installed for one job only: React's hooks and React Compiler rules (`eslint.config.mjs`, `npm run lint:hooks`). The compiler silently skips any component that breaks them; `--max-warnings` in that script is a ratchet, lower it as findings are fixed and never raise it. Replace a suppressed `exhaustive-deps` with `useEffectEvent` rather than a disable comment, which also makes the compiler skip the component. The whole-project gate is `npm test && npm run tokens && npm run lint:hooks && npx tsc --noEmit && npm run typecheck:scripts && npm run build`. The `typecheck:scripts` step matters: `scripts/` is outside the main tsconfig, and on 2026-09-06 a monitoring module was deleted while two cron reporter scripts still imported it. `tsc --noEmit` stayed green, CI caught it and nobody looked (CI on `main` was already red), and every scheduled cron failed for three days.

**That gate cannot see a page that renders the wrong thing.** When a change
materially changes a Counter page's rendered UI, run one targeted fidelity
check after the final edit:

```bash
npm run fidelity -- --grep <pageId>
```

Do not run the full `npm run fidelity` suite after routine changes. The full
desktop-and-mobile sweep is reserved for an explicit request, a release check,
or a scheduled run. Skip fidelity entirely for backend-only work, tests,
mechanical refactors with no rendered output change, and documentation. The
targeted check needs the dev server and a working database; if fixture data is
missing, report that precondition instead of treating empty-state landmark
differences as a product regression.

---

## Before touching any dashboard or mobile UI, read this

**Read [`DESIGN.md`](DESIGN.md).** This branch (`dashboardv2`) runs on **Counter**
— Bricolage Grotesque for page titles and the wordmark only, DM Sans tabular
figures for every number, JetBrains Mono for captions/folios/SKUs/status
labels, `oklch()` `ct-` tokens in `src/styles/counter.css` as the only colour
source, 8px/5px radii, both a light and a dark theme asserted by test. The old
pre-Counter design system (a serif italic display face, cream-toned hex
colours, hairline-bordered panels, a red hover-bar row pattern) is being
deleted page by page as each route is rebuilt, and as of 2026-09-04 it is
**gone from `src/app/dashboard/`**: the `(editorial)` route group no longer
exists. Every page that renders anything is under `(counter)`. Five routes sit
outside it — `chat`, `operations/costs`, `operations/recipes`,
`stores/[id]/edit` and `pnl/[storeId]` — and all five are redirect shims;
`src/proxy.ts` intercepts them before render, and they exist as the fallback
if that map and the tree ever disagree. Four are a bare `redirect()`.
`pnl/[storeId]` is not: it carries the query string through and issues a 308
via `permanentRedirect`, because owners have that URL bookmarked and
`storeViewTabs` links to it with a `range` that must survive the hop. Read it
before you assume it is one line.
The phone shell is Counter too now; `src/app/(mobile)/m/layout.tsx` renders
`MTabs` from `@/components/counter`. So the default assumption for anything
you open is Counter, not legacy — this paragraph said the opposite ("a
majority of `src/app/dashboard/**` and the mobile shell") until the rebuild
overtook it. Generic Tailwind/shadcn
output is wrong on a Counter page, and so is output copying the old serif
system — neither is what a rebuilt page should look like.

**Building or rebuilding a page? Use the `counter-page` skill
(`.claude/skills/counter-page/`) and DESIGN.md "Page layout" first.** More
than four blocks under the answer means tabs; a `Fold` holds one thing, never
"the rest of the page"; lists stop at 5–8 rows with "Show all"; phone gets the
same tabs. Pages kept being built as one long scroll until this was written
down (40 files are on the `KNOWN` ratchet in `scripts/page-layout-lint.ts`;
it only shrinks).

**The rules are a build failure, not prose to remember. Run `npm run tokens`.**
It enforces, on `src/app/dashboard/**`, `src/app/(mobile)/m/**`,
`src/components/counter/**` and `src/lib/counter/**`: no colour literal
outside `counter.css`, no generic Tailwind palette colour, no page branching
on a `SectionData` status, no page importing Prisma or a server action
directly, no page importing `framer-motion` directly, no page or page client
importing or rendering `AppShell`/`PhoneShell` (they belong to a layout), no
`next/font` declared outside the root layout without `preload: false` (Next
puts the root `not-found` in every route's entry graph, so a font preloaded
there is downloaded on every screen and painted on almost none — this rule
walks `src/app/**` and `src/components/**`, wider than the roots above), no
directory under a `(counter)` route group holding a `page.tsx` without a
`loading.tsx` beside it, and no `page.tsx` under a `(counter)` route group
`await`ing a `get*Sections(...)` loader instead of the not-awaited
`get*SectionPromises(...)` streaming shape (six routes are exempted by name —
the order-detail, alerts and menu-item pairs, each because all of its sections
come from a single load; the list and the reason for each are in
`scripts/counter-lint.ts`). It has documented holes (regex, not an AST) — see
`DESIGN.md` and the module comment in `scripts/counter-lint.ts`.

Two things the linter cannot check, because they need judgment:

- **A figure shown on two pages comes from one function in
  `src/lib/counter/`.** That layer exists and is now the largest in the app:
  ~40 helper modules plus `src/lib/counter/adapters/**`, one adapter per
  route, each exporting `get*SectionPromises(...)`. `prime-cost.ts` is the
  worked example — its docblock names itself "the one function that owns
  prime cost", and `targets.ts` defers to it rather than recomputing.
- **Sizes, units, names and words each have one home** (owner, 2026-12-23:
  "everything in the dashboard should be shown naturally", changed in one
  place). A pack size, and the unit an item is said in, is set on Sizes & list
  (`CountItem.layers`); `inventory/pack-save.ts` makes the older copies follow.
  Print a quantity or a price through `shown-unit.ts` with `loadPacks`, never
  a raw `recipeUnit`; an item's name through `plain-names.ts`; a bill's unit
  code through `bill-units.ts`; a day through `when.ts`; the money words
  (sales, what you keep, app fees) through `words.ts`, and the ones only some
  pages print through `page-words.ts`; a store through
  `shortStoreName`. A new rule goes in the shared file, not the page.
- **An adapter takes `accountId` and filters every query by it.** `accountId`
  is the tenancy boundary, not `ownerId` and not `storeId` — see
  `src/lib/auth-scope.ts`. The page reads it from the session and passes it
  in; adapters do not fetch their own session. `adapters/ingredients.ts` is
  the pattern to copy. This is judgment, not lint: `adapters/prices.ts` and
  `adapters/new-count.ts` both shipped querying `CanonicalIngredient` with no
  `where` at all, and a green gate had nothing to say about it. `StockCount`
  and other store-owned models reach the boundary through
  `store: { accountId }`; in raw SQL, join `"Store"` and filter on it.
- **Don't split or restructure files >400 lines without reading
  [`docs/refactor-playbook.md`](docs/refactor-playbook.md).** The methodology
  assumes a re-export shim at the original path (and that shim must NOT have
  `"use server"` — it breaks Next.js re-exports), contract tests with mocked
  Prisma, and an explicit mobile-import check (`src/app/(mobile)/m/**` ∪
  `src/lib/mobile/**`). New patterns discovered during a split get added back
  to the playbook.

## Going live

**Merging to `main` does not deploy. `npm run ship` does.** Production is
built from the `release` branch; `vercel.json` (`git.deploymentEnabled`) tells
Vercel to build no other branch, so a pull request, a push and a merge each
cost nothing there. `npm run ship` moves `release` forward to `main`
(`scripts/ship.sh`, never a force push), and that one push is one production
build for everything merged since the last ship. Set up 2026-11-30: `main`
was taking 5 to 19 commits a day, each one a production build of 8
CPU-minutes, with a preview build for every push before it.

- Finished work is not live until someone ships. Say so when reporting a
  merge, and never ship on your own: it is the owner's call, like a push.
  The one standing exception (owner, 2026-12-19): a merged agent batch PR
  labelled `auto-fix-batch` ships itself through
  `.github/workflows/auto-ship.yml`, unless it carries `hold-ship` or
  `needs-owner-yes`. Agents never run `npm run ship` themselves.
- A change that needs its database change first (`prisma db push`) ships after
  that, as before; the gap between merge and live is now wider, so check the
  order rather than assume it.
- Shipping a new `PLAYER_VERSION` restarts every menu board for a few seconds.
  Ship those outside 10am–2am where it can wait.
- A ship that changed only docs, tests, `scripts/`, `tizen-app/` or
  `.github/` is skipped by `scripts/vercel-ignore.sh` (`ignoreCommand`), which
  builds whenever it cannot tell. `tests/scripts/vercel-ignore.test.ts` pins
  both rules. Add a folder to its list only if `next build` never reads it.
- No preview links by default. For one, run `vercel` in the branch's folder.
- The production branch itself is a Vercel project setting (Settings →
  Environments → Production → Branch Tracking), not in this repo.

## CI and build speed

**Read [`docs/ci-speed.md`](docs/ci-speed.md) before changing how tests run,
what CI waits for, or how Vercel builds.** It holds what was measured on
2026-12-11, the plan the owner agreed, and what was decided against and why
(sharding, `isolate: false`, `npm install` on Vercel, affected-only test
runs). Build on that list and update its status table; do not re-profile from
scratch or reach for a rejected lever without new numbers. Two rules came out
of it: import `date-fns` by subpath (`date-fns/format`), never the index, and
keep anything DOM-only in `tests/setup/testing-library.ts` behind its
`document` check. Both exist because the cost is paid once per test file,
556 times a run.

The merge gate is four checks that run side by side: `Unit tests`,
`Typecheck, hooks lint, Counter rules` and `ml` from `ci.yml`, and bundle
budget's `check`. The `e2e` browser tests are report-only in their own
workflow (`e2e.yml`); do not wait for them before merging.

## Live errors

Every failure the live site records (`ErrorEvent`, failed or cut-off jobs,
failed Ask answers) becomes one GitHub issue labelled `live-error` +
`auto-found`, through `/api/cron/monitoring/live-errors` and
`.github/workflows/live-errors.yml`. In a catch block, `logger.error("[area]
what failed", err)` is all it takes to be heard. Put fixed words in the first
argument and the error in the second, never a name or an amount in the words:
the repo is public, and `src/lib/monitoring/live-errors.ts` decides what may be
published.

## Database queries

**Read [`docs/query-rules.md`](docs/query-rules.md) before adding or changing
any query, loader, adapter, bulk write or per-page background call.** In
short: load a figure once for the widest span and slice it; per-store views
filter the all-stores load; no queries in loops; independent loads in
parallel; bulk writes with one revalidate; one background call per page view;
and a before/after query count and timing, with identical figures, in every
PR that changes a query.

## Database migrations

Convention is `prisma db push` + a hand-written `prisma/manual-migrations/YYYY-MM-DD_*.sql`.
**Never `prisma migrate dev`** — it would reset the Neon production database.

**Run `npm run db:drift` before any schema change.** It reports differences between
schema.prisma and the live database. It must say "No difference detected" before you start;
if it doesn't, the database is carrying objects the schema no longer declares, and `db push`
will offer to delete them as the price of your migration. That happened once: the 2026-08-17
audit removed three models from the schema and left the tables in the database, so adding one
nullable column on 2026-08-19 came with a prompt to drop 129 rows. Resolve drift first, as its
own change, with the data archived — never by reaching for `--accept-data-loss`.

## Modern web guidance skill

`.claude/skills/modern-web-guidance/` is the Chrome/Edge/Firefox/MDN teams'
`modern-web-guidance` skill (installed 2026-11-19 with
`npx modern-web-guidance@latest install`, pinned in `skills-lock.json`;
refresh with `npx skills update`). Use it for client-side HTML/CSS/JS work,
adapting its vanilla examples to Counter's tokens and rules above, which win
where the two differ. Its CLI sends anonymous usage data to Google unless
`DISABLE_TELEMETRY=1` is set, so set it. Browser support follows the skill's
default: Baseline Widely available features freely, anything newer only with
the fallback its guide gives.

## ui-sdk

`@ui-sdk/react` and `@ui-sdk/core` (Vercel Labs, unstyled behaviour
components) were installed 2026-11-25 at the owner's ask, pinned to an exact
beta version because the API still moves between betas. Read
`node_modules/@ui-sdk/react/docs/llms.txt` and the `ui-sdk` skill
(`.agents/skills/ui-sdk`, pinned in `skills-lock.json`) before using it. Style
its parts with Counter tokens (or the crew page's brand aliases) through their
`data-slot` and state attributes; never load its `web.css`. Every pop-up still
goes through `ModalDialog`, except the bottom sheets the owner asked to move to
the SDK (2026-11-25): every crew sheet on `/checks/<code>` (the how-to in
`how-sheet.tsx` with its Carousel in `how-photos.tsx`; the ⋯ menu, photo, done
and note sheets in `crew-sheets.tsx`) and the phone dashboard's `PhoneSheet`
(store picker, date range, Ask threads; `shell/phone-drawer.tsx`) are ui-sdk
Drawers, so they can be dragged down to close. The date picker's month grid
(`shell/calendar.tsx`) is a ui-sdk Calendar drawn with Counter's own markup, for
its arrow-key and screen-reader behaviour. All of them load with
`next/dynamic` so the SDK stays out of every first load (the Drawer alone is
~130 KB raw; `/checks/[code]` sits near its budget), and each page fetches the
chunk once it is up. In jsdom ui-sdk renders popups into `<body>` (no top
layer), so tests read a sheet off `document`; `tests/setup/dialog-shim.ts`
stubs the `ResizeObserver`, `getAnimations` and `CSS.supports` it needs.

## Other references

- Refactor playbook (split big files safely): [`docs/refactor-playbook.md`](docs/refactor-playbook.md)

## graphify

This project has a graphify knowledge graph at graphify-out/.

Rules:
- Before answering architecture or codebase questions, read graphify-out/GRAPH_REPORT.md for god nodes and community structure
- If graphify-out/wiki/index.md exists, navigate it instead of reading raw files
- For cross-module "how does X relate to Y" questions, prefer `graphify query "<question>"`, `graphify path "<A>" "<B>"`, or `graphify explain "<concept>"` over grep — these traverse the graph's EXTRACTED + INFERRED edges instead of scanning files
- After modifying code files in this session, run `graphify update .` to keep the graph current (AST-only, no API cost)
