# Inventory: trim, measured portions, and pictures that explain

Date: 2026-12-09 · Owner-approved mock-up:
https://claude.ai/artifact/SjZwoRKedpEbuzje57vck3 (drawn in the Inventory
redesign's phone system, https://claude.ai/artifact/YFL92fxjtTpdriEZsCHtqK)

## Why

The owner wants to know, item by item, whether what the stores used matches
what they sold, so waste and loss show up as their own number. Today three
things make that number wrong for prepped and portioned items:

1. **Trim is not counted.** Tomatoes lose 23% to the slicer's end caps. Every
   inventory screen treats that as missing. `CanonicalIngredient.yieldFactor`
   exists but only recipe costing reads it.
2. **Portions in the recipes are guesses.** The owner measured them
   (2026-12-09): a tomato slice is 17.7 g (recipe says 0.05 lb = 22.7 g);
   loaded fries take 157–186 g of sauce (recipe says 3.6 oz = 102 g); add
   sauce is 15 g (recipe 0.5 oz = 14.2 g).
3. **Not accounted for and To order run on the older engine**
   (`inventory/store-inventory-context.ts`), which reads menu items by name and
   never sees a modifier. Tomato only reaches an order through "Mod: Add
   Tomato", and add/light sauce are modifiers, so those screens think almost
   none were used. Bought vs sold already reads the orders themselves
   (`bought-vs-sold.ts` `expectedUse`) and gets this right.

The owner also wants every Inventory screen, and the rest of the dashboard
after it, to explain itself with photos, drawings and motion that follows the
arithmetic, written down so other agents build it that way.

## Goals

- One function owns "what the orders used", trim included. Bought vs sold, Not
  accounted for and (Part 2) To order all read it, so they cannot disagree.
- Every difference splits three ways: **cut off as trim** (expected),
  **thrown out, logged**, and **short** (the rest). The owner's word on these
  screens is "Short", as the redesign uses it.
- The measured numbers go into the live data, each change shown to the owner
  first.
- `DESIGN.md` and the `counter-page` skill carry five rules for pictures and
  motion that explain.

## Non-goals

- No yield-test screen in the app (owner chose typed-in numbers; maybe later).
- No change to how invoices are matched or priced.
- No new flags or red badges: a sentence says whether a difference is bigger
  than normal variation (owner decision on the Summary, kept).

## Anti-goals

- A screen showing trim as $0 or "0%" for an item nobody has measured. Unknown
  is said in words ("Trim not measured"), never a number.
- Two screens giving two different "short" figures for the same item and week.
- Rebuilding the same screen files the `inventory-match-design` branch is
  rebuilding, at the same time.

## Two parts

**Part 1 (now, beside the redesign branch).** Builds the shared module
(came in, sold, trim, logged, short) with its tests, the `CanonicalIngredient`
columns, `DESIGN.md` and `.claude/skills/counter-page/SKILL.md`, and the
live-data scripts. **No inventory screen's figures change in Part 1**
(builder's call): Bought vs sold's `basis` and `loadGap`'s `GapRow` stay as
they are, because the redesign branch edits `inventory-home.ts` and
`inventory-item.ts`, which read `GapRow`, and a screen whose figure drops with
no trim line to explain it would mislead. The live-data changes do move food
cost (recipe costing already reads `yieldFactor` and the recipe amounts), which
is intended.

Collisions checked: `inventory-match-design` does not touch `bought-vs-sold.ts`,
`adapters/bought-vs-sold.ts` or `adapters/count.ts`; `count-flow-v2` changes one
line of `count.ts`, so Part 1 leaves `count.ts` alone and Part 2 switches it.

**Part 2 (after `inventory-match-design` merges).** `loadGap` and Bought vs
sold's rows switched onto the shared module (the `GapRow` change lands here),
then the screens, wording,
photos, motion and drawings from the mock-up; To order
(`adapters/draft-orders.ts`) moved onto the shared use; the crew count's
"weigh the bottle" entry (after `count-flow-v2` lands, which owns
`src/components/count-flow/**`).

## Approaches considered

- **A. Yield on the ingredient, one shared use function, three-way split
  (chosen).** Reuses `yieldFactor`; works for any prepped item once measured;
  food cost gets more accurate for free.
- B. Count tomatoes in slices. Rejected: bakes tomato size (an 8% swing) into
  the case number and does not work for diced onion or sauce.
- C. A yield-test screen. Deferred: bigger build, not needed to start.

For the shared use: extend `bought-vs-sold.ts`'s order-based `expectedUse`
(already handles add-ons, the delivery-pack rule, removals, cancelled orders)
rather than fixing the older name-based engine. The older engine stays for any
caller not moved yet.

## The arithmetic

Per item, per store, between two finished inventories:

```
used       = inventory at start + came in − inventory at end
sold       = Σ orders × recipe amount            (what landed on the plate)
trim       = sold × (1 / yieldFactor − 1)         (only when measured)
logged     = Σ InventoryAdjustment in the window  (all reasons, as loadGap does)
short      = used − sold − trim − logged
```

- `yieldFactor = 1` and no measurement on record means **not measured**:
  trim is shown as "not measured", and `short` is computed as if none, with the
  row saying so. A measured item has a recorded measurement (below).
- **Logged is split, not lumped** (builder's call): *thrown out* (waste
  reasons: dropped, burnt, remake, went bad, damage) is its own line; theft,
  sent back and other stay a separate "other logged" line, as the one-item
  page already shows "Theft, sent back". `short` subtracts both.
- **Bought is the same on both screens** (builder's call, from the owner's
  anti-goal): `loadGap` adopts Bought vs sold's invoice rules (only checked
  invoices; rejected and waiting bills named, free goods by the same rule), so
  the shared module owns both "came in" and "sold". Sharing only the use would
  leave the two screens disagreeing.
- Bought vs sold keeps its existing row kinds (`gap`, `four_weeks`, `week`,
  `unknown`); only `gap` rows (inventory at both ends) get the three-way split
  and subtract logged waste. The other kinds show trim as part of "sold".
- Dollars: `short × costPerRecipeUnit`. Trim and sold are never shown as a loss.
- Noise sentence: when an item has a measured spread (tomato: ±8% from size),
  the row says whether `short / used` is within it.
- "Enough for N" uses the menu item that uses the most of the ingredient over
  the window (tomato → burgers ordered Chris's Way, sauce → cups).
- Tomato and sauce reach an order only through modifiers, which is how the
  owner says the line works (2026-12-09): tomato on Chris's Way (both
  versions) and Add Tomato; sauce on Chris's Way, Eddy's Way and Add Sauce;
  Light Sauce is 9.5 g (owner, 2026-12-09). All five are mapped to Otter's modifier
  names at all three stores, and no burger recipe has its own tomato or sauce
  line (checked 2026-12-09). An order with Chris's Way *and* Add Tomato counts
  two slices.

## Where a measurement lives

`CanonicalIngredient` gets three nullable columns (additive; `db push` plus a
hand-written `prisma/manual-migrations/2026-12-xx_ingredient_trim.sql`, after
`npm run db:drift` says no difference):

- `yieldMeasuredAt DateTime?`: when the trim was measured. Null = not measured.
- `yieldNote String?`: what was measured, in the owner's words, for the "How
  this is worked out" fold.
- `yieldSpread Float?`: the normal swing as a fraction (tomato 0.08).

## Live data (each shown to the owner before it runs)

| Item | Change |
|---|---|
| Tomato (`imported fresh tomato bulk 5x6`) | `yieldFactor` 0.77, measured 2026-12-09, spread 0.08 |
| Mod: Add Tomato | 0.05 lb → 17.7 g (0.039 lb) |
| Mod: Add Sauce | 0.5 oz → 15 g (0.529 oz) |
| Mod: Light Sauce | 0.25 oz → 9.5 g (0.335 oz), owner's figure 2026-12-09 |
| Loaded, Loaded Fries, Mod: Loaded Plain | 3.6 oz → 29 g (1.02 oz): 186 g − 157 g; first applied as 172 g by mistake, corrected same night |
| Extra Chris N Eddy's Sauce (side) | pre-filled cup → 1.52 oz house sauce + 1 cup portion 2 oz + 1 lid |
| House sauce count | keep Cases (4 bags) → Bags (64 oz); bottles become a weighed layer in Part 2 |
| Onions | stay `yieldFactor` 1, not measured, until the owner's onion test |

Pre-filled cups stay on the count list until the cases run out; the side of
sauce no longer draws on them, so they will read as bought-not-sold in that
time, and the row says why.

## Every modifier accounted for (owner, 2026-12-09)

Audit of the last 4 weeks at all three stores: 93,042 modifier uses over 215
kinds; 204 kinds reach a recipe, 11 do not (162 uses, 0.2%). The owner's
rulings, all in Part 1 as live data or arithmetic:

- **Halal.** Four Otter names, one rule: the beef on the sliders it covers
  swaps one for one from regular ground beef to `ground beef 73/27 halal
  creekstone`. Coverage follows how Otter sends it:
  - "Halal Meat" arrives once per slider in combos that pick per slider (a
    2 Slider Combo with both halal carries it twice), so it covers **one
    slider**.
  - "Make them Halal" and "Make the Triples Halal" arrive once for a pack and
    cover **every slider in it** (the same once-per-slider count as
    `pack-toppings.ts`).
  - "Make it Halal" covers its one slider.
  All times the line's quantity. "Make it a Triple" on a halal slider is halal
  too. This replaces "Halal add-ons move nothing" in `bought-vs-sold.ts`, and
  food cost gets the same swap. The waste log must offer both beefs under
  plain names ("Ground beef", "Ground beef, halal"); check it does.
- **Fountain drinks.** Lemonade (Minute Maid lemonade syrup), Mr. Pibb 20 oz
  and the "+ Mr. Pibb" combo choice get the house drink recipe: 2.5 fl oz of
  their syrup + 20 oz cup + lid + straw. Dr. Pepper is no longer sold; its
  past orders (13, last on Hollywood DoorDash 30 Nov) count as Pibb Xtra.
  Check that a combo's drink choice does not add a second cup and lid on top of
  the combo recipe's own.
- **Skipped by the owner** (do not matter): Cheese On The Side, Light Salt,
  Grilled Cheese Top Bun, Open item.
- Already right: Remove Cheese, No Pickles, No Bread, No Salt (the removal
  rule); Meat and Cheese, Reverse Bun, Extra Crispy (use nothing extra).
- **Kept right:** a weekly check lists any modifier or menu item rung in the
  last 7 days that reaches no recipe, with its count, so a new menu button
  cannot go uncounted quietly. Where it reports (the app's alerts feed,
  `ALERTS_INGEST_URL`, or the developer pages) is the builder's call.

## Pictures and motion that explain (goes into DESIGN.md, owner 2026-12-09)

1. **Show the real thing.** Every item a person must recognise shows its
   photo (ingredient or menu item) on rows, sheets, waste, orders and counts.
   No photo: its initial on a tile, never a blank.
2. **A total that is a sum is drawn, not only written.** One bar, split in the
   order of the sentence; ink only, the unknown or short part dashed.
3. **Motion follows the arithmetic.** When a breakdown opens (only on a tap),
   its lines arrive in calculation order, each bar piece grows with its line,
   and the answer lands last with one wash; about a second in all. Page
   entrances stay ~330 ms (Motion rule 1 is amended for tap-opened
   breakdowns only).
4. **Draw a unit people cannot picture.** When an amount means nothing on its
   own (64 oz, 23%), draw the object: slices and ends, a bag becoming bottles
   becoming cups. Inline SVG, labelled for screen readers.
5. **Headline figures count up once** when a screen opens, never on refresh.

All of it within the existing motion rules: duration tokens, transform and
opacity only, zeroed under `prefers-reduced-motion`, no framer-motion.

## Checks

- Unit tests for the shared use: trim, not-measured, modifiers (Add Tomato,
  Add/Light Sauce), loaded fries, the side-of-sauce sub-recipe with cup and
  lid, logged waste subtraction, and that Bought vs sold and `loadGap` give the
  same `short` for the same item and window.
- Query rules (`docs/query-rules.md`): `loadGap` moving to order-based use
  changes its queries; the PR carries before/after query counts and timings.
- Whole-project gate from CLAUDE.md. Part 1 changes no rendered page beyond
  figures, so fidelity runs in Part 2.

## Left to the builder

File layout of the shared module; test fixture shapes; how orders are loaded
for any window. Note: `loadBoughtVsSold` reads only the current week and the
five before it, while the Missing report lets the owner pick any of a store's
last 12 counts, so the shared loader takes a window, not "this week".

No ingredient has `yieldFactor` below 1 today (checked 2026-12-09), so there is
no "set for costing but never measured" case to handle.
