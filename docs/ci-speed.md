# CI and build speed: what was measured, what was decided

Read this before changing how tests run, what CI waits for, or how Vercel
builds. The owner agreed this plan on 2026-12-11 after a measured
investigation. Build on it. Do not re-profile from scratch or pick a lever
from the "decided against" list without new numbers that change the reason
given there.

## Status

| # | Change | Status |
|---|---|---|
| 1 | Import `date-fns` by subpath | Done, #349 |
| 2 | Load testing-library only where there is a DOM | Done, #349 |
| 3 | Move the e2e job out of the merge gate, into its own workflow | Done, #352 |
| 3b | Run typecheck, lint and Counter rules beside the unit tests, not before them | Done, #352 |
| 4 | Remove the daily redeploy from `scripts/refresh-otter-jwt.ts` | To do; verify the fallback first (below) |
| 5 | Run `prisma generate` once per Vercel build | To do |

Update this table when one lands, with the CI timing before and after.

**CI after 1 and 2 (#349, two runs, 2026-12-12):** "Unit tests" 119s and
129s, against 145 to 228s over the twelve runs before it (median about 185s).
Import went from 219 to 323s down to 91s and setup from 51 to 82s down to 17s
(first run, summed across workers). What is left is mostly the tests
themselves (83s) and starting jsdom (74s), which these two changes do not
touch. The `web` job was 192s and 209s; e2e blocks nothing but is still
waited for, which is change 3.

**CI after 3 and 3b (#352, first run, 2026-12-12):** the gate was 110s, the
`Unit tests` job (install 17s, tests 83s). `static` took 73s and `ml` 61s
beside it; `e2e` took 137s in its own workflow and was not waited for. Before
#349 the same wait was 210 to 310s. One run, and the test step has ranged
from 83s to 129s since #349, so expect 110 to 155s.

## What the merge gate is

Merge when these four checks pass: `Unit tests`, `Typecheck, hooks lint,
Counter rules` and `ml` from `.github/workflows/ci.yml`, and `check` from
`bundle-budget.yml`. They run side by side, so the gate takes as long as the
slowest, which is the unit tests.

`e2e` (`.github/workflows/e2e.yml`, "Browser tests") is not in the gate. It
runs on the same PRs and reports, but it is `continue-on-error` and cannot
fail, so do not wait for it. `gh pr checks <n> --watch` waits for everything,
that job included; watch the four above instead.

`main` has no branch protection, so none of this is enforced by GitHub. It is
what people and agents wait for.

## What was measured (2026-12-11 and 12)

**The merge gate took 210 to 310 seconds, and unit tests were 145 to 228
seconds of it.** In the `web` job of `.github/workflows/ci.yml`: install 18s,
typecheck 9s, hooks lint 24s, Counter rules under 1s. The other jobs run
beside it: e2e 130 to 160s (once 374s), bundle budget 70 to 80s, ML 51s.

**The test time was overhead paid once per file, not slow tests.** 556 files,
6,664 tests; 461 files run under `node`, 95 under jsdom. Loading imports was
50 to 55% of the time. The 25 slowest files held only 23% of it, so fixing
individual tests cannot move the total.

- The `date-fns` index (`from "date-fns"`) took about 630 ms to load, against
  57 ms for `date-fns/format`. Eight source files imported it and 150 test
  files reached one of them.
- `tests/setup/testing-library.ts` loaded `@testing-library/react`, the DOM
  matchers and the dialog shim for every file, about 75 ms each, including
  the 461 node files that cannot use any of it.
- The generated Prisma client costs 115 to 170 ms where reached, even when
  `@/lib/prisma` is mocked, because 56 source files import values from
  `@/generated/prisma/client`. Not addressed.

**Vercel builds were already quick.** A production build is live about 62s
after the push (median of 16). The container then spends about 30s saving the
build cache, exits at about 93s, and is billed in whole minutes: 2 min x 4
vCPU. `npm ci` is about 27s of the build, a warm `next build` 14 to 27s. So a
Vercel change only saves money if the container exits in under 60s; anything
less only shortens time to live.

**One production build a day was wasted.** `.github/workflows/refresh-otter-jwt.yml`
ends by asking Vercel to redeploy (`redeployVercel()` in
`scripts/refresh-otter-jwt.ts`). No file has changed, so
`scripts/vercel-ignore.sh` cancels it, every day, for one billed minute. It
also means production does not pick up the refreshed `OTTER_JWT` that way.
The script's comment says `getOtterJwt()` falls back to a live login; that
was not verified, and must be before the redeploy is removed.

## Decided: do

1. **`date-fns` by subpath.** `import { format } from "date-fns/format"`, one
   function per import. `tests/scripts/date-fns-subpath.test.ts` fails if the
   index comes back anywhere in `src/`, `tests/` or `scripts/`. The production
   bundle does not change: `optimizePackageImports` in `next.config.ts`
   already did this for the browser.
2. **Testing-library only where there is a DOM.** The setup file checks for
   `document` and loads the rest with `await import(...)`. This replaced the
   planned split into two Vitest projects: same saving, no second list of
   which file runs where. A node test that calls a DOM matcher now fails
   loudly, which is correct.
3. **e2e in its own workflow.** It is report-only (`continue-on-error`), so
   it cannot stop a merge, yet "CI is green" waited for it. If it is ever
   made blocking, that is 2.5 minutes back on every merge: decide it, do not
   drift into it.

   **3b, added 2026-12-12: the unit tests get a job to themselves.** They
   used to wait behind typecheck (9s), hooks lint (24s) and Counter rules in
   one job. Those now run in `static`, beside them. One more job and one more
   `npm ci`, on free runners. This is not sharding: the tests still run as
   one readable job.
4. **Drop the daily redeploy**, after the check above.
5. **One `prisma generate` per Vercel build.** It runs in `postinstall` and
   again in `buildCommand`, about 3s each.

Measured locally for 1 and 2 together, same machine, four workers, back to
back: 88.0s on `main`, 48.7s with both (import 159s to 47s, setup 48s to 10s,
summed across workers). The CI figures are under the status table above; they came in above the
85 to 110s that was estimated from these, so the local run overstates the
saving on CI.

## Decided against, and why

- **Splitting tests across parallel jobs (`--shard`).** It works, but it
  turns one readable job into several to save about a minute. Come back to it
  only if the gate still hurts after 1 to 3.
- **`isolate: false`, for all files or for "mock-free" ones.** Without
  isolation 345 to 470 tests fail, in a set that changes with run order:
  `vi.mock("@/lib/prisma")` and the auth mocks leak between files. Limiting it
  to files with no mocks was green (192 files), but it depends on a naming
  rule, and the first file to break the rule causes exactly that kind of
  failure.
- **`--pool=threads`.** Slower here, and `tests/lib/harri-token-store.test.ts`
  fails (`process.chdir()` is not supported in workers).
- **Running only the tests a change affects (`--changed`).** It follows
  imports, so tests that read files instead (`counter-lint`, `tests/scripts/**`)
  can be skipped when they should run.
- **Deleting tests.** The time is per file, not per test.
- **`npm install` in place of `npm ci` on Vercel.** It would reuse the cached
  `node_modules` (15 to 20s), at the price of an install that can differ from
  the lockfile, and alone it does not get a build under the one-minute line.
- **`typescript.ignoreBuildErrors` on Vercel.** `main` has no branch
  protection, so nothing guarantees CI's `tsc` ran before a ship.
- **A bigger build machine, or turning the Turbopack build cache off.** The
  first costs more for the same rounding; the second takes compile from about
  8s to about 33s.

## Maybe later

- Cache `node_modules` and `.next/cache` in the bundle-budget job. Only worth
  it once that job is the slowest one left.
- The second CI run on every push to `main` doubles runner minutes but not
  the wait, and it is the only check a direct push gets. Keep it. The
  repository is public, so the minutes are free.

## If you measure again

Compare like with like: `npx vitest run --maxWorkers=4` on both sides, back to
back on the same machine, and read the bucket line Vitest prints (transform,
setup, import, tests, environment). `--experimental.importDurations.print`
names the slow imports. For Vercel, `vercel inspect <url> --logs` gives the
phases; do not open a preview's pages (previews share production's Redis).
