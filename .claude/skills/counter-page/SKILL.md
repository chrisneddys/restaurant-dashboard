---
name: counter-page
description: MANDATORY before building, rebuilding or mocking any dashboard or phone page (src/app/dashboard/**, src/app/(mobile)/m/**), including "Made Plain" rebuilds and new tabs or sections. Page layout checklist so pages don't become long scrolls.
---

# Building a Counter page

This is the checklist form of DESIGN.md "Page layout". Read that section
once; then work through this list for the mock, again for the build, and
paste the last block into the PR body.

The mistake this exists to stop: a page built as one long stack. On
2026-11-20 the Labor rebuild shipped as one long scroll on desk and phone,
and ~40 other pages had the same shape (a short plain top, then an
"Every figure, as before" fold holding the whole old page).

## Plan the page before writing code

1. Write down the page's one question ("How much did we keep this week?").
2. List every block the page will show. Put the answer and up to four
   blocks on the first tab. Group everything else into at most five tabs
   with one- or two-word names. If a group has no name an owner would tap,
   delete it rather than fold it.
   Or, where each part has one answer worth reading before the tap, a
   **home list** in place of the tab bar (DESIGN.md "Page layout" 2a,
   owner-approved for Inventory 2026-12-07): the answer block, then at most
   five `HomeLine`s. Each line carries its own answer and a "how sure" tag,
   and opens one screen on its own route with a back arrow; that screen
   follows this checklist again and gets no list or tabs of its own. The
   store is picked with `StoreBar`, not a second in-page row.
3. For each list: what are the top 5–8 rows, and where does "Show all"
   go?
4. Phone: the same tabs in the same order, rows as stacked cards. Will
   every tab label fit at 360 px?

Show this plan in the mock (desk and phone, both tabs visible) before
building. The owner reviews mocks before builds.

## Build

- Head in this order: `Answer` (one sentence), `BigNumber` with vs last
  period, `Freshness`, status in words. Missing input = labelled
  ("Waiting on Harri"), never $0 or 0.0 h.
- Tabs: shared `Tabs` from `@/components/counter/ui`, as links with
  `?tab=` so reload, back and shared links keep the tab.
- Home list instead: `HomeList` / `HomeLine` from `@/components/counter/ui`,
  one streamed `Section` per line with `placeholder={<HomeLine … loading />}`
  so the line holds its space; `StoreBar` from `@/components/counter` for the
  store (it writes `?store=`), and a `layout.tsx` for the section that hands
  it the store list (`StoreBarStores`). `src/app/dashboard/(counter)/count/`
  is the worked example.
- `Fold` only for one secondary thing ("How this is worked out", the full
  statement). Never "Every figure, as before".
- `NeedsYou` collapsed, at most three groups, one fix button each.
- Lists capped with "Show all N".
- No model/table names, build notes or mono paragraphs in the UI.
- Shared blocks, `useAct`/`useLeaving` for presses (DESIGN.md Motion).
- Pictures and motion that explain: photo on every item row, a drawn sum,
  motion in the order of the arithmetic (DESIGN.md "Pictures and motion that
  explain").
- Loading (DESIGN.md "Page layout" rule 9): every streamed block is a
  `Section`, never your own `<Suspense>`; `next/dynamic` loading is
  `<LoadingBlock />`, never `null`; the route's `loading.tsx` lists the first
  tab's sections in the same order; a late line keeps its height empty.

## Check

- `npm run tokens`. `page-too-long`, `fold-holds-a-page` and
  `home-list-too-long` (a sixth line) fail the build.
  Never add a file to `KNOWN` in `scripts/page-layout-lint.ts` to get
  green. If you fixed a listed page, delete its line (the check tells you
  with `page-layout-known-stale`).
- `no-raw-suspense` and `no-empty-dynamic-loading` fail the build if a
  page can pop in or jump while it loads.
- The linter can't see lists without a cap, a page that hides its length in
  child components, or a phone tab that is 5 screens long. Check those by
  eye at 390 px and 1440 px.
- `npm run fidelity -- --grep <pageId>` per CLAUDE.md, if a database is
  available.

## PR body block

```
Page layout (DESIGN.md "Page layout")
- Question: …
- Tabs: Summary (answer + N blocks) · … · …
  (or: Home list: … · … · …, each line's answer and the screen it opens)
- Lists capped: … (top N, Show all)
- Folds: … (one thing each)
- Phone: same tabs; longest tab ≈ … px at 390 wide / not measured
```
