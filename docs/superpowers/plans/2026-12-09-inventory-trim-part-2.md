# Inventory trim — Part 2: the screens explain it

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Inventory screens (desk and phone, one client each) read Part 1's `loadItemFlows`, show every difference as sold / cut off as trim / thrown out, logged / short, with the item's photo, a drawn sum, motion that plays the arithmetic in order, and drawings for units nobody can picture; To order counts trim and modifiers; the count can weigh an open bottle minus its plastic.

**Architecture:** Server side, `loadItemFlows` gains an open end (now) and "enough for N"; the Inventory home adapter's Not accounted for and item loaders switch from `loadGap` to it, and To order's on-hand switches from the name-based engine to it. Words stay in `src/lib/counter/inventory-home.ts`. The clients under `src/app/dashboard/(counter)/count/**` (phone pages import the same clients) render the new rows with existing `inventory-ui.tsx` pieces (`Rise`, `Photo`, `Sheet`) and `ih-*` motion classes in `src/styles/counter-inventory-home.css`.

**Tech Stack:** Next.js 16 App Router, React 19, TypeScript, Prisma 7, Vitest, Playwright fidelity.

**Spec:** `docs/superpowers/specs/2026-12-09-inventory-trim-and-explain-design.md` (Part 2 section, the arithmetic, "Pictures and motion that explain"); owner-approved mock-up https://claude.ai/artifact/SjZwoRKedpEbuzje57vck3. Part 1 plan beside this file.

## Global Constraints

- Branch `inventory-trim-2` in `/Users/vardanvanyan/rd-inventory-trim`, from origin/main 12396e09. Stage by path; never `git add -A`.
- Before any UI task: read DESIGN.md "Page layout", "Motion rules (owner, 2026-11-19)" and "Pictures and motion that explain (owner, 2026-12-09)", and `.claude/skills/counter-page/SKILL.md`. Colours only from `ct-` tokens; no new colour literals; `npm run tokens` must pass.
- Owner words on these screens: **Short**, **More than expected**, **Cut off as trim**, **Thrown out, logged**, **Theft, sent back** (other logged), **Trim not measured**. Owner's word is "inventory", never "count", in anything a person reads (`tests/app/inventory-words.test.tsx`).
- Unknown is said in words, never 0 or $0. Kept apart, never netted (short vs more than expected).
- The breakdown plays in arithmetic order only when opened by a tap: lines `Rise` 90 ms apart (`--ct-dur-*` tokens), each bar piece grows with its line, "Short" lands last with one wash; ~1 s total; page entrances stay ≤ ~330 ms. Transform/opacity only; zero under reduced motion; no framer-motion.
- Every query filters by `accountId`; no queries in loops; before/after query count and timing in the PR for every changed loader (`docs/query-rules.md`).
- Whole gate before the PR: `npm test && npm run tokens && npm run lint:hooks && npx tsc --noEmit && npm run typecheck:scripts && npm run build` (load the main checkout's `.env.local` into the shell for `build`, never copy it). Then targeted fidelity for each Inventory page (Task 8 adds their ids).
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **A store with only one finished inventory:** Not accounted for and the item page say "needs two inventories" in words; no zero rows. → test in Task 2.
2. **Trim measured but nothing sold in the window:** the trim line reads "—" with "nothing sold", never "0 lb". → test in Task 3.
3. **An open bottle typed lighter than its plastic (60 g with a 68 g tare):** counts 0, and the screen says "lighter than an empty bottle — check the scale". → test in Task 6.
4. **Halal beef on To order:** gets days left from its halal sales, not "no sales". → test in Task 5.
5. **Reduced motion:** the breakdown renders all lines at once with no wash. → test in Task 4.

---

### Task 1: `loadItemFlows` grows an open end and "enough for N"

**Files:** Modify `src/lib/counter/adapters/item-flow.ts`, `src/lib/counter/item-flow.ts`, `src/lib/counter/bought-vs-sold.ts` (export only); Test `tests/lib/counter/adapters/item-flow.test.ts`, `tests/lib/counter/item-flow.test.ts`.

**Interfaces — produces:**
- `loadItemFlows({ accountId, storeId, from: Mark, to: Mark | { at: Date } })`: with no `countId` on `to`, `end` is null (so `used`/`short` null) and everything else is computed to `to.at`. Logged window becomes `[from.at, to.at)` like sold (Part 1 deferred minor).
- `LoadedItemFlow` gains `onHandNow: number | null` = `start + cameIn − sold − trimQty − thrownOut − otherLogged` (null if any input null) and `enough: { dish: string; per: number; n: number } | null` — the menu item that used the most of this ingredient in the window, its amount per one sold as bought (recipe amount ÷ yield factor when trim is measured, so trim is included), and `n = round(short / per)` when short > 0.
- `itemFlow` exports `onHand(input): number | null` (pure, same arithmetic).

- [ ] Failing tests: `open end gives on hand now and no short`; `logged entry exactly at from.at counts, exactly at to.at does not`; `enough for N picks the dish that used the most` (fixture: burgers via Add Tomato 0.039 lb × 1,180 vs a salad 0.1 lb × 10 → dish "Chris's Way", per = 0.039 ÷ 0.77, n = round(short ÷ per)); `no sales → enough null`.
- [ ] Run `npx vitest run tests/lib/counter/item-flow.test.ts tests/lib/counter/adapters/item-flow.test.ts` → FAIL.
- [ ] Implement. Per-dish use comes from the same order rows `expectedUse` reads; compute it alongside, not with extra queries.
- [ ] Tests PASS; query count unchanged (mocked count in the test).
- [ ] Commit — "Inventory flow: on hand now, one window for logged and sold, and enough for how many".

### Task 2: Not accounted for and the item page read the flow

**Files:** Modify `src/lib/counter/inventory-home.ts` (`MissingRow`, `pairOf`, words `rowWorking`/`missingNote`), `src/lib/counter/adapters/inventory-home.ts` (`loadMissingBoard`), `src/lib/counter/adapters/inventory-item.ts` (`ItemOne.gap`); Test `tests/lib/counter/inventory-home.test.ts`, `tests/lib/counter/adapters/inventory-home.test.ts`, `tests/lib/counter/adapters/inventory-item.test.ts`.

**Interfaces — produces:** `MissingRow` keeps its fields and gains `start, cameIn, sold, trim (ItemFlow["trim"]), thrownOut, otherLogged, withinSpread, spread, enough, trimNote`; `expected = start + cameIn − sold − trim − logged`, `found = end`, `dollars = shortDollars`. `ItemOne.gap.row` becomes the same `MissingRow` (one type for list and page). `loadGap` and `/report` stay as they are.

- [ ] Failing tests: `a tomato row splits sold, trim, thrown out and short` (mock-up week: 25 + 75 − 30, sold 46, trim measured 0.77 → short ≈ 7.26 lb, enough ≈ 143 (0.039 lb ÷ 0.77 per burger)); `an unmeasured item says trim not measured and counts none`; `a store with one inventory has no pair` (Review Focus 1); `the totals equal the sum of the rows, short and more-than-expected apart`.
- [ ] FAIL → implement (one `loadItemFlows` per store pair, stores in parallel) → PASS.
- [ ] Query count/timing before and after for the Missing board and item page, live DB read-only, into the commit body.
- [ ] Commit — "Not accounted for: sold, trim, logged and short, from the same figures as Bought vs sold".

### Task 3: The breakdown, the bar and the words

**Files:** Create `src/app/dashboard/(counter)/count/breakdown.tsx` (client); Modify `src/app/dashboard/(counter)/count/item/[id]/item-client.tsx` (replace the one-sentence `Since` with `<Breakdown>`), `src/app/dashboard/(counter)/count/missing/missing-client.tsx` (row sub-line "expected 37 lb after trim, found 30 lb"; "Trim not measured" dashed pill), `src/lib/counter/inventory-home.ts` (words), `src/styles/counter-inventory-home.css` (`ih-flow-*`); Test `tests/app/inventory-breakdown.test.tsx`.

**Interfaces — produces:** `<Breakdown row={MissingRow} from={string} to={string} unit={string} />` renders, in order: Inventory of {from} · + Came in · − Sold ({enough.dish} × n) · − Cut off as trim {pct}% *or* "Trim not measured" · − Thrown out, logged · − Theft, sent back (only if > 0) · = Should be there · Found {to} · **Short {qty} · {$}** (or "More than expected"). Under it one ink bar split sold / trim / logged / short (short dashed), and the sentence: "{short} is {pct}% of what was used; {spread sentence}" or nothing when no spread. Quantities in kitchen boxes when the item has sized layers (`kitchenQty`), else the recipe unit.

- [ ] Failing tests: `lines appear in arithmetic order with the owner's words`; `trim measured, nothing sold → "—" and "nothing sold"` (Review Focus 2); `unmeasured → "Trim not measured", no trim line value`; `short within spread → "within what size alone can swing"`; `more than expected is said, not negative short`.
- [ ] FAIL → implement → PASS; `npm run tokens`.
- [ ] Commit — "Inventory: the item breakdown says where every pound went".

### Task 4: Motion that plays the arithmetic, and the count-up

**Files:** Modify `breakdown.tsx`, `src/styles/counter-inventory-home.css`, `src/app/dashboard/(counter)/count/missing/missing-client.tsx` and `bought/bought-client.tsx` (headline `CountUp` from `@/components/counter/motion`); Test `tests/app/inventory-breakdown.test.tsx`, `tests/styles/counter-motion.test.ts` (extend).

**Interfaces:** breakdown lines use `<Rise i>` with a new `--ct-dur-inv-flow: 90ms` step token (in `src/styles/counter.css`, zeroed with the others under reduced motion); bar pieces get `ih-grow-x` with `animation-delay` = their line's index × the token; the Short line gets a one-shot wash class `ih-wash` (opacity of a `ct-` warn-wash pseudo-element, transform/opacity only). Plays only inside a `Sheet`/tap-opened view (`data-fresh` set by the opener), not on page load.

- [ ] Failing tests: `each line's delay increases in arithmetic order`; `reduced motion: no delays, no wash` (Review Focus 5); motion test: the new token is zeroed under `prefers-reduced-motion` and no rule animates height/width/margin/padding.
- [ ] FAIL → implement → PASS; `npm run tokens && npm run lint:hooks`.
- [ ] Commit — "Inventory: the breakdown plays in the order it adds up".

### Task 5: To order counts trim and modifiers

**Files:** Modify `src/lib/counter/adapters/draft-orders.ts` (on hand and daily rate), `src/lib/counter/adapters/inventory-home.ts` (`loadOrderBoard` if it passes inputs); Test `tests/lib/counter/adapters/draft-orders.test.ts`.

**Interfaces:** on hand = `LoadedItemFlow.onHandNow` from `loadItemFlows({ from: last finished inventory, to: { at: now } })`; daily rate = (sold + trim) over the same window ÷ its days (min 1 day); `DraftRow` shape unchanged. Items with no finished inventory keep today's "never entered" path. The name-based engine stays for any other caller.

- [ ] Failing tests: `tomato on hand subtracts trim` ; `halal beef gets days left from halal sales` (Review Focus 4); `Add Tomato on Chris's Way reduces tomato on hand`; `an item never on a finished inventory stays never entered`.
- [ ] FAIL → implement → PASS; before/after query count and timing for `loadOrderBoard` (live DB read-only) in the commit body.
- [ ] Commit — "To order: what is left counts trim, halal and every modifier".

### Task 6: Weigh the open bottle, minus its plastic

**Files:** Modify `src/lib/counter/count-layers.ts` (`LayerInput` gains `tare?: number` grams and `weighed?: true`; `resolveLayers`, `parseLayers`, `shelfTotal`, `describeShelf`), `src/components/count-flow/boxes.tsx` (a weighed layer shows "How many on the scale" and "Weight on the scale (g)"), `src/app/dashboard/(counter)/count/setup/setup-client.tsx` (set tare on a layer), `src/lib/counter/actions/count.ts` (`saveCountItemSetup` validation); data: extend `scripts/inventory/2026-12-09-measured-portions.ts` with one change — house sauce's unsized "Sauce bottles" layer becomes `{ label: "Open bottles on the scale", of: "g", weighed: true, tare: 68, per: 1/28.3495 }` (oz per gram); Test `tests/lib/counter/count-layers.test.ts`, `tests/components/count-flow/boxes.test.tsx`.

**Interfaces:** a weighed value is stored in `breakdown` as `[n, grams]`; net grams = `max(0, grams − n × tare)`; `shelfTotal` adds net × per. Crew words (English and Spanish, as the count flow does): "Put the open bottles on the scale", "lighter than an empty bottle — check the scale".

- [ ] Failing tests: `2 bottles at 1,232 g → (1,232 − 136) g of sauce = 38.66 oz`; `60 g with one bottle → 0 and the warning` (Review Focus 3); `a reopened item shows the typed numbers`; `Spanish words exist`.
- [ ] FAIL → implement → PASS. Dry-run the data script (read-only) → one change; **owner gate before `--apply`**.
- [ ] Commit — "Inventory: open bottles are weighed, less their plastic".

### Task 7: Pictures — real photos, and drawings for units

**Files:** Modify `src/app/dashboard/(counter)/count/inventory-ui.tsx` (`Photo` prefers the ingredient's uploaded photo via `/api/canonical-ingredients/{id}/photo` when `hasPhoto`, then the static map, then the initial tile; add `ingredientId?` and `hasPhoto?` props), the loaders that build rows (pass `hasPhoto` = `photoBlobPathname != null`, selected in the existing queries); Create `src/app/dashboard/(counter)/count/unit-drawings.tsx` (inline SVG, `role="img"` + `aria-label`): `SlicerDrawing` (one tomato → 8–9 slices + 2 ends dropping, caption from the measured note) and `BagDrawing` (1 bag = 1.7 bottles = 42 cups, from the item's layers and the side-of-sauce recipe), shown in the breakdown when the item has one (match by ingredient name pattern in one map, `UNIT_DRAWINGS`); Test `tests/app/inventory-photo.test.tsx`, `tests/app/unit-drawings.test.tsx`.

- [ ] Failing tests: `an uploaded photo wins over the static map`; `no photo anywhere → the initial`; `tomato breakdown shows the slicer drawing with an aria-label`; `an item without a drawing shows none`.
- [ ] FAIL → implement → PASS; `npm run tokens`.
- [ ] Commit — "Inventory: real photos, and drawings for a tomato and a sauce bag".

### Task 8: Fidelity ids, waste-log search, gate, PR, ship

**Files:** Modify `e2e/fidelity/manifest.ts` (entries `inventory-missing` → `/dashboard/count/missing`, `inventory-item` → `/dashboard/count/item/[id]` with the tomato id from fixtures, following the nearest existing entries' shape), `src/app/dashboard/(counter)/count/waste/log-sheet.tsx` (search also matches `rawName`).

- [ ] Waste-log test: searching "halal" and "creekstone" both find halal beef; commit.
- [ ] Manifest entries; `npm run fidelity -- --grep inventory-missing` and `--grep inventory-item` with the dev server and the main checkout's env (report a missing-fixture precondition rather than treating empty states as a regression).
- [ ] Whole gate (Global Constraints). Screens checked by eye at 390 px and 1440 px (desk and phone share clients). PR with the counter-page block, query evidence from Tasks 2 and 5, the owner gate result from Task 6. Merge when CI is green. `npm run ship` — the owner said "do all the parts then ship".
