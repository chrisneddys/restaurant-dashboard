# Inventory trim, measured portions and every modifier counted — Part 1

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One tested function that owns came in / sold / trim / logged / short per item, halal counted as halal beef, the owner's measured portions in the live data, a daily check for unlinked sales, and the "pictures and motion that explain" rules in DESIGN.md — without changing any Inventory screen's figures (that is Part 2).

**Architecture:** Pure arithmetic in a new `src/lib/counter/item-flow.ts`, fed by the order-based use book in `bought-vs-sold.ts` (extended with a halal swap) and Bought vs sold's invoice rules. A loader beside it (`adapters/item-flow.ts`) takes any window. Food cost gets the same halal swap in `cogs-materializer.ts`. Live data changes go through one dry-run-first script.

**Tech Stack:** TypeScript, Next.js 16, Prisma 7 / Postgres (Neon), Vitest.

**Spec:** `docs/superpowers/specs/2026-12-09-inventory-trim-and-explain-design.md`

## Global Constraints

- Work in `/Users/vardanvanyan/rd-inventory-trim` (branch `inventory-trim`). Stage files by path, never `git add -A`.
- Do not edit any file `inventory-match-design` or `count-flow-v2` changes: no `src/app/**/count/**`, `src/lib/counter/inventory-home.ts`, `adapters/inventory-home.ts`, `adapters/inventory-item.ts`, `adapters/draft-orders.ts`, `adapters/count.ts`, `src/components/count-flow/**`, `src/styles/**`.
- No Inventory screen's figures change in Part 1. `BvsRow.basis` and `GapRow` keep their meaning.
- Every query filters by `accountId` (store-owned models through `store: { accountId }`). Read `docs/query-rules.md` before Task 4.
- Never `prisma migrate dev`. Schema: `npm run db:drift` must say "No difference detected" first, then `prisma db push`, plus a hand-written `prisma/manual-migrations/2026-12-09_ingredient-trim.sql`. **The `db push` and the `--apply` run of Task 6 write to production: stop and get the owner's yes, showing the exact change, before each.**
- Owner's numbers, exactly: tomato `yieldFactor` 0.77, spread 0.08, measured 2026-12-09; tomato slice 17.7 g; Add Sauce 15 g; Light Sauce 9.5 g; loaded fries 172 g; in-house sauce cup 1.52 oz (64 oz ÷ 42) + 1 cup portion 2 oz + 1 lid; fountain drink 2.5 fl oz syrup + 20 oz cup + lid + straw.
- Unknown is said in words, never 0: an item with no `yieldMeasuredAt` has trim "not measured".
- Whole-project gate before the PR: `npm test && npm run tokens && npm run lint:hooks && npx tsc --noEmit && npm run typecheck:scripts && npm run build`. No fidelity run (no rendered change).
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **A halal entry on an item with no beef recipe** (a drink, fries): swaps nothing, counted as unlinked, not a negative beef figure. → test in Task 2.
2. **Removal and halal on the same line** ("Remove Cheese" + "Make them Halal" on a Triple Pack): each follows the pack rule on its own; beef total unchanged by the cheese removal. → test in Task 2.
3. **Logged waste for an item that sold nothing in the window:** short can go negative ("more than expected"); never NaN, never hidden. → test in Task 3.
4. **Trim measured but `costPerRecipeUnit` null:** amounts given, dollars null, not $0. → test in Task 3.
5. **The data script run twice:** the second dry run reports "nothing to change"; `--apply` twice writes once. → step in Task 6.

Known limit, said to the owner: Otter's add-on rows are summed per item, not per order line, so a "Make it a Triple" rung on a halal slider stays regular beef (rare; the spec's wish to count it halal is not reachable from summed rows).

---

### Task 1: Measurement columns on the ingredient

**Files:**
- Modify: `prisma/schema.prisma` (model `CanonicalIngredient`, after `yieldFactor`)
- Create: `prisma/manual-migrations/2026-12-09_ingredient-trim.sql`

**Interfaces:**
- Produces: `CanonicalIngredient.yieldMeasuredAt DateTime?`, `yieldNote String?`, `yieldSpread Float?`, each with a `///` doc comment saying what null means.

- [ ] **Step 1:** Run `npm run db:drift`. Expected: "No difference detected". If not, stop and report to the owner (CLAUDE.md: resolve drift first, never `--accept-data-loss`).
- [ ] **Step 2:** Add the three columns; write the SQL file (`ALTER TABLE "CanonicalIngredient" ADD COLUMN IF NOT EXISTS ...` ×3, additive only, header comment like `2026-12-06_crew-inventory-count.sql`).
- [ ] **Step 3:** Run `npx prisma generate && npx tsc --noEmit`. Expected: clean.
- [ ] **Step 4:** **Owner gate**: show the SQL; on yes run `npx prisma db push`, then `npm run db:drift` → "No difference detected".
- [ ] **Step 5:** Commit `prisma/schema.prisma prisma/manual-migrations/2026-12-09_ingredient-trim.sql` — "Ingredients: when trim was measured, what was measured, and its normal swing".

### Task 2: Halal swap in the use book

**Files:**
- Modify: `src/lib/counter/bought-vs-sold.ts` (`Modifier`, `buildUseBook`, `expectedUse`, the module docblock's "Halal add-ons move nothing")
- Test: `tests/lib/counter/bought-vs-sold.test.ts`

**Interfaces:**
- Produces: `Modifier` gains `| { kind: "swap"; from: ReadonlySet<string>; to: string }`. `UseBook.modifier(recipeId)` returns it for a recipe whose name matches `/halal/i` when the tracked items include one regular beef (`rawName` matches `/ground beef/i` and not `/halal/i`) and one halal beef (`/ground beef.*halal/i`); otherwise `{ kind: "add" }`. `Expected.halalUses` stays (counted after the pack rule).
- In `expectedUse`: a swap reads the parent like a removal — `takeOff(parent, from)` × uses is subtracted, and the same total quantity is added to `to`. No parent recipe → `unlinkedAddOns`.

- [ ] **Step 1: Write the failing tests** in a new `describe("halal", ...)`:
  - `"Halal Meat" once on a 2 Slider Combo swaps one Double's beef`: parent recipe 2 × Double (3.4 oz beef each); one add-on row `uses: 1` → regular beef 6.8 − 3.4 = 3.4 oz, halal 3.4 oz.
  - `twice swaps both`: `uses: 2` → regular 0, halal 6.8.
  - `"Make them Halal" on 2 Sliders and Fries covers both sliders` (pack rule ×2) → regular 0, halal 6.8.
  - `"Make the Triples Halal" on 2 Triples and Fries` → halal 10.2 oz, regular 0.
  - `on an item with no beef it swaps nothing and is unlinked` (Review Focus 1): parent = a drink recipe → no beef keys, `unlinkedAddOns` +1.
  - `with Remove Cheese on the same pack, beef is unaffected` (Review Focus 2).
- [ ] **Step 2:** Run `npx vitest run tests/lib/counter/bought-vs-sold.test.ts`. Expected: the new tests FAIL.
- [ ] **Step 3:** Implement as in Interfaces; update the docblock to state the owner's rule (2026-12-09) and the per-line limit above.
- [ ] **Step 4:** Run the same command. Expected: all PASS.
- [ ] **Step 5:** Commit — "Bought vs sold: a halal slider uses halal beef, one for one".

### Task 3: `itemFlow`, the one owner of came in / sold / trim / logged / short

**Files:**
- Create: `src/lib/counter/item-flow.ts`
- Test: `tests/lib/counter/item-flow.test.ts`

**Interfaces:**
- Consumes: nothing from earlier tasks at the type level (pure).
- Produces:
  ```ts
  export type TrimInfo = { factor: number; measuredAt: Date | null; spread: number | null; note: string | null }
  export type LoggedEntry = { reason: InventoryAdjustmentReason; qty: number }
  export type ItemFlowInput = {
    start: number | null; cameIn: number | null; end: number | null; // recipe units
    sold: number | null; trim: TrimInfo; logged: ReadonlyArray<LoggedEntry>; cost: number | null
  }
  export type ItemFlow = {
    used: number | null; sold: number | null
    trim: { state: "measured"; qty: number } | { state: "not_measured" }
    thrownOut: number; otherLogged: number
    short: number | null; shortDollars: number | null
    /** short ÷ used within ±spread; null when no spread or no used. */
    withinSpread: boolean | null
  }
  export function itemFlow(input: ItemFlowInput): ItemFlow
  export const THROWN_OUT_REASONS: ReadonlySet<InventoryAdjustmentReason> // DROPPED, BURNT, REMAKE, EXPIRY, DAMAGE
  ```
  `used = start + cameIn − end`; `trimQty = sold × (1/factor − 1)` only when `measuredAt` is set; `short = used − sold − trimQty − thrownOut − otherLogged`. Any null input among start/cameIn/end/sold → `used`/`short` null.

- [ ] **Step 1: Write the failing tests:**
  - `tomato week from the mock-up`: start 25, cameIn 75, end 30, sold 46.0, factor 0.77 measured, spread 0.08, logged `[{EXPIRY, 3}]`, cost 1.6 → used 70, trim ≈ 13.74, thrownOut 3, short ≈ 7.26, shortDollars ≈ 11.6, withinSpread false.
  - `not measured: trim is said, short counts none`: factor 1, measuredAt null → `trim.state === "not_measured"`, short = used − sold − logged.
  - `factor set but never measured is still not measured`.
  - `theft and returns are other logged, not thrown out`: `[{THEFT, 2}, {SUPPLIER_RETURN, 1}]` → thrownOut 0, otherLogged 3.
  - `logged waste with nothing sold goes negative, never NaN` (Review Focus 3).
  - `no price: amounts given, dollars null` (Review Focus 4).
  - `a missing inventory end: used and short null`.
- [ ] **Step 2:** Run `npx vitest run tests/lib/counter/item-flow.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 3:** Implement in `src/lib/counter/item-flow.ts`, docblock naming it "the one function that owns short", like `prime-cost.ts`.
- [ ] **Step 4:** Same command. Expected: PASS.
- [ ] **Step 5:** Commit — "Inventory: one function owns came in, sold, trim, logged and short".

### Task 4: `loadItemFlows` for any window

**Files:**
- Modify: `src/lib/counter/adapters/bought-vs-sold.ts` — export the order and invoice loaders it already has, parameterised by window instead of "this week and five before" (no behaviour change for its own callers).
- Create: `src/lib/counter/adapters/item-flow.ts`
- Test: `tests/lib/counter/adapters/item-flow.test.ts` (mocked Prisma, the pattern in `tests/lib/counter/adapters/`)

**Interfaces:**
- Consumes: `buildUseBook`, `expectedUse` (Task 2); `itemFlow`, `TrimInfo` (Task 3).
- Produces: `export async function loadItemFlows(opts: { accountId: string; storeId: string; from: { countId: string; at: Date }; to: { countId: string; at: Date } }): Promise<Map<string, ItemFlow>>` keyed by ingredient id. Came in uses Bought vs sold's invoice rules (checked invoices only; rejected and waiting named, free goods by its rule). Sold = `expectedUse` over orders in `(from.at, to.at]`. Logged = `InventoryAdjustment` in the same window. Start/end = the two counts' whole lines (`anchorLineWhere`, imported, not copied).

- [ ] **Step 1: Write the failing tests:** `every query is scoped to the account` (inspect mocked `where`s); `one window, one load per source` (query count equals the number of sources, no per-ingredient queries); `the bought figure equals Bought vs sold's for the same window` (same fixture through both); `halal and modifiers reach sold` (fixture with Add Tomato + Halal Meat).
- [ ] **Step 2:** Run `npx vitest run tests/lib/counter/adapters/item-flow.test.ts tests/lib/counter/adapters/bought-vs-sold.test.ts`. Expected: new tests FAIL, existing PASS.
- [ ] **Step 3:** Implement; independent loads in one `Promise.all` (docs/query-rules.md).
- [ ] **Step 4:** Same command. Expected: all PASS.
- [ ] **Step 5:** Record before/after query count and timing for Bought vs sold's own load (`docs/query-rules.md` method) in the commit body; figures must be identical. Commit — "Inventory: load an item's flow for any two inventories".

### Task 5: Halal swap in food cost

**Files:**
- Modify: `src/lib/cogs-materializer.ts` (beside `removalMatchFor` / `removalCreditPerUse`, ~lines 42–110 and the modifier bucket ~395–425, ~515–530)
- Test: the existing cogs-materializer test file (`tests/lib/cogs-materializer*.test.ts`)

**Interfaces:**
- Produces: `export function halalSwapFor(result: RecipeCostResult): boolean` (name matches `/halal/i`); a halal modifier's cost per use = `removalCreditPerUse(parent, beefMatch)` priced at halal beef's cost per unit minus the same at regular beef's. Applied with `packToppingMultiplier` like other modifiers.

- [ ] **Step 1: Write the failing test:** `a halal Double costs 3.4 oz × (halal − regular) more`: regular $3.49/lb, halal $3.99/lb → +$0.10625 per Double.
- [ ] **Step 2:** Run the cogs-materializer tests. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run them. Expected: PASS.
- [ ] **Step 5:** Commit — "Food cost: a halal slider is priced at halal beef".

### Task 6: The owner's measured portions, as one dry-run-first script

**Files:**
- Create: `scripts/inventory/2026-12-09-measured-portions.ts`

**Interfaces:**
- Produces: `npx tsx scripts/inventory/2026-12-09-measured-portions.ts` prints, per change, `before → after` and does nothing else; `--apply` writes all changes in one transaction and re-prints. Finds rows by name within the owner's account (no ids hard-coded). Idempotent.

Changes (spec "Live data" and "Every modifier accounted for"):
- Tomato `imported fresh tomato bulk 5x6 fresh`: `yieldFactor` 0.77, `yieldMeasuredAt` 2026-12-09, `yieldSpread` 0.08, `yieldNote` "Slicer test 9 Dec 2026, 18 tomatoes in two rounds: 77% usable, 17.7 g a slice, 8.7 slices a tomato. Ends and cores go in the trash."
- Mod: Add Tomato → 0.039 lb (17.7 g). Mod: Add Sauce → 0.529 oz. Mod: Light Sauce → 0.335 oz. Loaded, Loaded Fries, Mod: Loaded Plain (Cheese & Sauce Only) → 6.07 oz house sauce.
- Extra Chris N Eddy's Sauce: replace the pre-filled cup line with 1.52 oz house sauce + 1 `cup portion plastic 2 oz clear` + 1 `lid portion plastic 1.5, 2, 2.5 oz`.
- New drink recipes `Lemonade (20 oz cup)`, `Mr. Pibb (20 oz cup)`: 2.5 fl oz `syrup lemonade` / `syrup pibb xtra` + cup + lid + straw (copy the lines of `Sprite (20 oz cup)`). Item mappings: Lemonade → Lemonade recipe; Mr. Pibb (20 oz cup) and Dr. Pepper (20 oz cup) → Mr. Pibb recipe; sub-item "+ Mr. Pibb (20 oz cup)" → Mr. Pibb recipe; at every store it was sold.
- Sub-item mappings for "Halal Meat", "Make them Halal", "Make the Triples Halal" (every store and sku seen in orders) → `Mod: Make Halal`.

- [ ] **Step 1:** Write the script; dry run. Expected: the list above, nothing written.
- [ ] **Step 2:** Read-only check for double cups: for `Slider Fries & Drink Meal Deal` and other combos whose recipe holds a cup + lid, does the drink choice sub-item map to a drink recipe that also holds them? If yes, add to the script: the combo recipe drops its own cup + lid line (the drink carries it). Dry run again.
- [ ] **Step 3:** `npm run typecheck:scripts`. Expected: clean.
- [ ] **Step 4:** **Owner gate**: paste the dry-run output to the owner; on yes run `--apply`, then the dry run again → "nothing to change" (Review Focus 5).
- [ ] **Step 5:** Commit the script — "Recipes: the owner's measured tomato, sauce and drink portions, and halal linked".

### Task 7: Daily check for sales that reach no recipe

**Files:**
- Create: `src/lib/counter/unlinked-sales.ts`, `scripts/audit/unlinked-sales.ts`
- Modify: `.github/workflows/cogs-audit.yml` (one more step after `missing-cogs-days.ts`, same job)
- Test: `tests/lib/counter/unlinked-sales.test.ts`

**Interfaces:**
- Produces: `export function unlinkedSales(rows: { kind: "item" | "addOn"; name: string; store: string; qty: number; linked: boolean; ignored: boolean }[]): { name: string; kind: string; stores: string[]; qty: number }[]` sorted by qty desc; `IGNORED_UNLINKED` = the owner's skip list ("Cheese On The Side", "Light Salt", "Grilled Cheese Top Bun", /^Open item/). The script loads the last 7 days (one query per kind, account-scoped), writes a table to `$GITHUB_STEP_SUMMARY`, and exits 0 (a report, not a failure).

- [ ] **Step 1: Failing tests:** `lists what reaches no recipe, biggest first`; `the owner's skip list is left out`; `nothing unlinked → empty`.
- [ ] **Step 2:** Run `npx vitest run tests/lib/counter/unlinked-sales.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement module, script and workflow step.
- [ ] **Step 4:** Tests PASS; `npm run typecheck:scripts` clean; run the script locally read-only → expect an empty or near-empty table after Task 6.
- [ ] **Step 5:** Commit — "Audit: a daily list of sales that reach no recipe".

### Task 8: Pictures and motion that explain, written down

**Files:**
- Modify: `DESIGN.md` (new section after "Motion rules (owner, 2026-11-19)"; amend rule 1's ~330 ms with "except a breakdown opened by a tap, see below")
- Modify: `.claude/skills/counter-page/SKILL.md` (checklist line pointing at the section)

- [ ] **Step 1:** Add "Pictures and motion that explain (owner, 2026-12-09)" with the five rules verbatim from the spec, plus: the mock-up link, "within the motion rules above: `--ct-dur-*` tokens, transform and opacity only, zeroed under reduced motion, no framer-motion", and that photos come from `CanonicalIngredient.photoBlobPathname` / menu photos.
- [ ] **Step 2:** Add to the skill's checklist: "Pictures and motion that explain: photo on every item row, a drawn sum, motion in the order of the arithmetic (DESIGN.md)".
- [ ] **Step 3:** `npm run tokens`. Expected: pass (docs only).
- [ ] **Step 4:** Commit — "Design rules: pictures and motion that explain".

### Task 9: Gate, pull request, merge

- [ ] **Step 1:** Run the whole-project gate (Global Constraints). Expected: all green; record output.
- [ ] **Step 2:** `graphify update .`
- [ ] **Step 3:** Push `inventory-trim`, open a PR against `main` with the query counts from Task 4, the dry-run output applied in Task 6, and the known halal-triple limit. End the body with `🤖 Generated with [Claude Code](https://claude.com/claude-code)`.
- [ ] **Step 4:** When CI is green, merge (owner's standing rule). Going live is `npm run ship`, the owner's call; ask.
