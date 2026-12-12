import { getScopedStores } from "@/lib/account-stores"
import { count, pct, plural } from "@/lib/counter/format"
import { menuTab, navById, type SubNavItem } from "@/lib/counter/nav"
import { comparisonWindows, rangeLabel as labelOf, toQueryBounds, type ComparisonId, type DateRange } from "@/lib/counter/date-range"
import {
  awaitSections,
  classify,
  guardSection,
  type StreamedSections,
} from "@/lib/counter/adapters/types"
import { empty, mapReady, ready, type SectionData } from "@/lib/counter/section-data"
import type { DonutSlice, FigureProps, MListRow, QueueItem } from "@/components/counter"
import { menuMargin, type MenuMargin } from "@/lib/counter/item-economics"
import { buildMenuPlain, type MenuPlain } from "@/lib/counter/menu-plain"
import { addOnsOf, type AddOnRecipe, type AddOns } from "@/lib/counter/add-ons"
import {
  loadAddOnRecipes,
  loadMenuBefore,
  loadMenuNow,
  menuHubSpan,
  savedMenuHubRead,
  type MenuNow,
} from "@/lib/counter/adapters/menu-hub-reads"

/**
 * The Menu hub — `P.menuhub` (`docs/counter/counter-prototype.html:7274`).
 *
 * The smallest page in the rebuild: what the menu IS, and the three places you
 * work on it. Four figures, three links and a ring.
 *
 * ## Every cell is answerable, which is unusual here
 *
 * Labor lost two prototype cells and COGS lost two, because both asked for
 * things this schema does not publish. This page asks about the menu's own
 * shape — how many items, how many carry a recipe, how many modifiers are
 * still unmapped — and the answer to all of it is in the tables. Measured
 * 2026-08-28: 61 items across 8 categories, 78.1% blended margin, 7 unmapped
 * items, 15 uncosted modifiers of 54.
 *
 * ## THE MARGIN IS ON MENU REVENUE, AND IT WILL NOT MATCH COGS
 *
 * The margin is `item-economics.ts`'s `menuMargin` — booked cost over what
 * costed items COLLECTED after discounts, Packaging out — the same cell Menu
 * profit and Product mix print. (It used to be every `DailyCogsItem` row's
 * cost over every row's rung-up revenue: unmapped items at 100%, the boxes'
 * cost against no revenue, and a BOGO at twice its money.) The
 * COGS page divides the same cost by the statement's Total Sales and gets a
 * food cost of 28.4%, implying a 71.6% margin. **78.1% against 71.6%: seven
 * and a half points apart, and both correct.**
 *
 * They answer different questions. A menu page asks what an item is worth when
 * it sells — that is its own revenue. A cost page asks what the food line took
 * out of the business — that is Total Sales, because Total Sales is what the
 * P&L divides by. Ruling C-R1 forbids the menu basis ON THE COGS PAGE and says
 * nothing about this one.
 *
 * The strip cell therefore says "of menu revenue" in its own delta, and the
 * section note says the rest, exactly as the COGS items table already says
 * "these rows do not sum to the figure above, and are not meant to". A reader
 * who spots the gap must find the reason on the page, not in a commit.
 *
 * ## "The menu" is what the POS sold, not a catalogue
 *
 * Every count here is over the range's `OtterMenuItem` rows. An item nobody
 * ordered is not on this menu however long it has sat in a catalogue, and an
 * item sold once is. That is the only definition this schema can defend, and
 * it is the one the ring, the item count and both mapping gaps all use.
 */

/** One slice of the category ring, plus the count behind it. */
export interface MenuCategory {
  category: string
  items: number
}

export interface MenuHubHeadline {
  /** Four cells: Items · Blended margin · Unmapped · Uncosted modifiers. */
  cells: FigureProps[]
  /** Two: Blended margin · Unmapped. */
  phoneCells: FigureProps[]
  /** "61 items · 7 unmapped" — the phone's `.msub`. */
  sub: string
}

export interface MenuWorkSection {
  items: QueueItem[]
  /** The phone's `.mlist` — real `MListRow`s, each carrying its own href. */
  phoneRows: MListRow[]
}

export interface MenuCategoriesSection {
  slices: DonutSlice[]
  /** The item count, drawn in the hole — the prototype's `'84'`. */
  center: string
  meta: string
  note: string
}

export interface MenuHubSections {
  /** The page made plain (`menu-plain.ts`): kept share, earners, thin plates, to-dos. */
  plain: SectionData<MenuPlain>
  headline: SectionData<MenuHubHeadline>
  work: SectionData<MenuWorkSection>
  categories: SectionData<MenuCategoriesSection>
  /** The topping board: every add-on with its photo, cost and uses (`add-ons.ts`). */
  addOns: SectionData<AddOns>
}

export interface MenuHubInput {
  range: DateRange
  storeId: string | null
  accountId: string
  /** What the plain answer's kept share is set against. Defaults to the period before. */
  comparisonId?: ComparisonId
}

/**
 * The ring's colours, in the order `channels.ts` fixes its own bands: a
 * category keeps its colour as the mix moves, so a reader is not re-learning
 * the legend every week. `--line-strong` is last and deliberately neutral —
 * it is what a long tail gets, not a judgement about it.
 */
const SLICE_COLOURS = [
  "var(--mx-1)",
  "var(--mx-2)",
  "var(--mx-3)",
  "var(--mx-4)",
  "var(--ink-3)",
  "var(--line-strong)",
] as const

/** Slices drawn by name; the rest folded into one neutral wedge. */
const NAMED_SLICES = 5

interface MenuCounts extends MenuNow {
  /** `menuMargin` over the comparison window(s), or null with none. */
  before: MenuMargin | null
  beforeLabel: string | null
}

/**
 * The range's bounds, the store set and the span every saved read is
 * versioned over. One function, so the counts and the topping board key their
 * reads on the same stores and days.
 */
async function scopeOf(input: MenuHubInput) {
  const { range, storeId, accountId } = input
  const { startDate, endDate } = toQueryBounds(range)
  // Scoped through the account first, the same rule `channel-mix.ts` states at
  // length: without it a null `storeId` would mean every store in the database.
  const stores = await getScopedStores(accountId, storeId ?? null)
  const storeIds = stores.map((s) => s.id)
  const windows = comparisonWindows(range, input.comparisonId ?? "prev")
  const windowBounds = windows ? windows.map(toQueryBounds) : null
  return {
    accountId,
    startDate,
    endDate,
    storeIds,
    /** Sorted, for the keys: the same stores in another order are the same read. */
    ids: [...storeIds].sort(),
    windows,
    windowBounds,
    span: menuHubSpan(startDate, endDate, windowBounds),
  }
}

async function loadMenuCounts(input: MenuHubInput): Promise<MenuCounts> {
  const s = await scopeOf(input)
  if (s.storeIds.length === 0) {
    return {
      items: 0,
      categories: [],
      multiCategory: 0,
      onlyUncategorized: 0,
      unmappedItems: 0,
      modifiers: 0,
      unmappedModifiers: 0,
      menu: menuMargin([]),
      economics: [],
      before: null,
      beforeLabel: null,
    }
  }

  // The comparison is its own saved read, so a failed earlier window drops the
  // comparison — never today's figures — and is not saved as "no comparison".
  const windowBounds = s.windowBounds
  const beforeP = windowBounds
    ? savedMenuHubRead("before", { a: s.accountId, ids: s.ids, w: windowBounds }, s.span, () =>
        loadMenuBefore(s.accountId, s.storeIds, windowBounds),
      )
        .then((r) => r.before)
        .catch(() => null)
    : Promise.resolve(null)

  const [now, before] = await Promise.all([
    savedMenuHubRead("counts", { a: s.accountId, ids: s.ids, from: s.startDate, to: s.endDate }, s.span, () =>
      loadMenuNow(s.accountId, s.storeIds, s.startDate, s.endDate),
    ),
    beforeP,
  ])

  return {
    ...now,
    before,
    beforeLabel:
      s.windows === null ? null : s.windows.length === 1 ? labelOf(s.windows[0], "custom") : "the same weekday, 4 weeks",
  }
}

export { blendedMargin } from "@/lib/counter/blended-margin"

function headline(c: MenuCounts): MenuHubHeadline {
  const margin = c.menu.marginPct
  const marginCell: FigureProps = {
    label: "Blended margin",
    value: margin === null ? "—" : pct(margin, { scaled: true }),
    // The denominator, in the cell itself. A margin whose base is not named is
    // the defect this project has now fixed on four pages.
    delta: "of menu revenue, after discounts",
    deltaTone: "is-flat",
  }
  const unmapped: FigureProps = {
    label: "Unmapped",
    value: count(c.unmappedItems),
    delta: `of ${count(c.items)} sold · no recipe`,
    deltaTone: c.unmappedItems > 0 ? "is-down" : "is-flat",
  }

  return {
    cells: [
      {
        label: "Items",
        value: count(c.items),
        delta: `${count(c.categories.length)} categories`,
        deltaTone: "is-flat",
      },
      marginCell,
      unmapped,
      {
        label: "Uncosted modifiers",
        value: count(c.unmappedModifiers),
        delta: `of ${count(c.modifiers)} sold`,
        deltaTone: c.unmappedModifiers > 0 ? "is-down" : "is-flat",
      },
    ],
    // NOT a slice of `cells`: the phone's two are the two that need acting on,
    // and a page slicing by position gets the wrong pair the moment one cell is
    // withheld.
    phoneCells: [marginCell, unmapped],
    sub: `${count(c.items)} items · ${count(c.unmappedItems)} unmapped`,
  }
}

/**
 * The three places the menu is worked on.
 *
 * The name and the destination come from `nav.ts` — really, this time. This
 * block used to carry the sentence "Derived from nav.ts's own destinations
 * rather than hardcoded here, so a renamed route cannot leave this page
 * pointing at a page that moved" directly above three hardcoded href
 * literals: a comment asserting the exact property the code did not have, and
 * the kind that stops the next reader checking.
 *
 * Only the BODY is written here. That is copy about what a reader will find,
 * which is this page's to say; the name of the page and the way there are
 * not.
 */
const WORK: ReadonlyArray<{ key: string; lead: string; body: string; tab: SubNavItem }> = [
  {
    key: "catalog",
    lead: "A",
    body: "Everything the POS sells, with the recipe behind each item and what it is worth.",
    tab: menuTab("Catalog"),
  },
  {
    key: "recipes",
    lead: "B",
    body: "What each plate is made of, what it costs, and which are still unconfirmed.",
    // Not a Menu tab — Recipes is its own rail item, so it comes from there.
    tab: navById("recipes"),
  },
  {
    key: "menu-profit",
    lead: "C",
    body: "Volume against margin, and the groups worth acting on.",
    tab: menuTab("Profit"),
  },
]

function work(): MenuWorkSection {
  return {
    items: WORK.map((w) => ({
      key: w.key,
      // `good` on all three: these are destinations, not verdicts. The
      // prototype tones them the same way and for the same reason — a
      // navigation card coloured like a warning reads as a problem.
      tone: "good" as const,
      lead: w.lead,
      title: w.tab.label,
      body: w.body,
      // "Open catalog", "Open recipes", "Open profit" — built from the tab's
      // own label so the button cannot promise a page by a name the bar it
      // lands under does not use.
      act: `Open ${w.tab.label.toLowerCase()}`,
      href: w.tab.href,
    })),
    phoneRows: WORK.map((w) => ({
      key: w.key,
      title: w.tab.label,
      // The first clause only. The desk's full sentence is three lines at
      // 340px, and `.mlist`'s second line is one.
      detail: w.body.split(",")[0],
      // No figure on the right: these are destinations, not readings. `value`
      // is required, so it carries the chevron's own affordance and nothing
      // else — an empty string rather than a zero, which would read as one.
      value: "",
      href: w.tab.href,
    })),
  }
}

function categories(c: MenuCounts, rangeLabel: string): MenuCategoriesSection {
  const named = c.categories.slice(0, NAMED_SLICES)
  const rest = c.categories.slice(NAMED_SLICES)
  const restItems = rest.reduce((t, r) => t + r.items, 0)

  /*
   * `DonutSlice.value` IS A PERCENTAGE, not the count behind it. The arc is
   * drawn against the sum of every slice, so a raw count draws the ring
   * correctly either way — but the legend prints `pct(value, { scaled: true })`
   * beside each name, and a raw count there renders "23.0%" for 23 items out
   * of 61. Caught on the first render: the legend read 23.0 / 11.0 / 10.0 /
   * 10.0 / 5.0 / 9.0, which is the count column with a percent sign on it and
   * sums to 68 rather than 100.
   *
   * The COGS ring got this right by accident — its values were already
   * percentages of cost. This one had to convert.
   */
  // Divided by the SUM OF THE SLICES, not by the item count. Seven items carry
  // two categories, so the counts total 68 against 61 items — dividing by 61
  // gave a legend summing to 111.5%, which is what the first render showed.
  // The arc is already drawn against the slice sum, so this is also the only
  // divisor that makes the legend agree with the ring beside it.
  const placements = c.categories.reduce((t, r) => t + r.items, 0) || 1
  const share = (n: number) => (n / placements) * 100

  const slices: DonutSlice[] = named.map((r, i) => ({
    name: r.category,
    value: share(r.items),
    color: SLICE_COLOURS[i],
  }))
  if (restItems > 0) {
    slices.push({
      name: `Other · ${count(rest.length)}`,
      value: share(restItems),
      color: SLICE_COLOURS[SLICE_COLOURS.length - 1],
    })
  }

  const uncategorized = c.categories.find((r) => r.category === "Uncategorized")
  const lead = c.categories[0]

  return {
    slices,
    // The prototype's centre is the item COUNT, not a dollar figure — this ring
    // counts items, and a ring by cost is a different picture entirely (Drinks
    // is 23 of 61 items here and 7.1% of cost on the COGS page).
    center: count(c.items),
    meta: `${count(c.categories.length)} categories · ${rangeLabel}`,
    note:
      `${lead ? `${lead.category} is the largest at ${count(lead.items)} of ${count(c.items)} items. ` : ""}` +
      (uncategorized
        ? `${plural(uncategorized.items, "row")} ${uncategorized.items === 1 ? "carries" : "carry"} ` +
          `no category, but only ` +
          `${plural(c.onlyUncategorized, "item")} ${c.onlyUncategorized === 1 ? "is" : "are"} ` +
          `uncategorized everywhere — the POS emits ` +
          `some items with a category and sometimes without, so the rest appear twice. ` +
          `They are drawn as their own slice rather than folded into "Other": a ring that ` +
          `hides the menu's biggest data gap behind a neutral wedge is decoration. `
        : "") +
      // "1 items carry" was on screen at this account: one item is multi-category
      // right now, and the sentence said so twice wrongly — the noun and the
      // verb both have to agree with a number that comes from the data.
      `${plural(c.multiCategory, "item")} ${c.multiCategory === 1 ? "carries" : "carry"} ` +
      `more than one category, so the slices total ` +
      `${count(placements)} placements across ${count(c.items)} items and each share is of ` +
      `placements, not of items. This ring counts ITEMS, not money: a category with many ` +
      `cheap items is a wide slice here and a narrow one on the cost page.`,
  }
}

/**
 * What the topping board needs beyond the counts: every recipe's walk at
 * today's prices and how often each add-on was rung. Its own promise, so the
 * 0.8 s walk never holds up the sentence or the figures; it shares the
 * counts' economics for the booked total rather than loading them twice.
 */
async function loadAddOnInputs(
  input: MenuHubInput,
): Promise<{ recipes: AddOnRecipe[]; unmappedUses: number }> {
  const s = await scopeOf(input)
  // No stores: the board renders empty off the counts and never reads this.
  // Not saved, so an empty store set cannot share a key with anything.
  if (s.storeIds.length === 0) return loadAddOnRecipes(s.accountId, s.storeIds, s.startDate, s.endDate)
  return savedMenuHubRead("addons", { a: s.accountId, ids: s.ids, from: s.startDate, to: s.endDate }, s.span, () =>
    loadAddOnRecipes(s.accountId, s.storeIds, s.startDate, s.endDate),
  )
}

export function getMenuHubSectionPromises(
  input: MenuHubInput,
  rangeLabel: string,
): StreamedSections<MenuHubSections> {
  const countsP = classify(() => loadMenuCounts(input), {
    retryAction: "retryMenu",
    isEmpty: (c) => c.items === 0,
    // "No rows fall inside the current filters and date range. Widen either to
    // see figures." — which is the true cause of an empty menu window, and it
    // tells the reader what to do about it.
    emptyReason: "no_match",
  })

  const addOnInputsP = loadAddOnInputs(input)
  // Awaited only once the counts land; marked handled so a failure before then
  // is not an unhandled rejection (guardSection reports it on the board).
  addOnInputsP.catch(() => {})

  return {
    addOns: guardSection(
      countsP.then(async (sd) => {
        const a = await addOnInputsP
        return mapReady(sd, (c) =>
          addOnsOf({
            ...a,
            booked: c.economics.reduce((t, i) => t + (i.costed?.cost ?? 0), 0),
            // Concrete dates, as Recipes prints them: "over Nov 6 – Dec 5" reads in a sentence.
            rangeLabel: labelOf(input.range, "custom"),
          }),
        )
      }),
      "retryMenu",
    ),
    plain: guardSection(
      countsP.then((sd) =>
        mapReady(sd, (c) =>
          buildMenuPlain({
            menu: c.menu,
            before: c.before,
            beforeLabel: c.beforeLabel,
            items: c.economics,
            itemsSold: c.items,
            unmappedItems: c.unmappedItems,
            modifiers: c.modifiers,
            unmappedModifiers: c.unmappedModifiers,
          }),
        ),
      ),
      "retryMenu",
    ),
    headline: guardSection(
      countsP.then((sd) => mapReady(sd, headline)),
      "retryMenu",
    ),
    // The three destinations do not depend on the data and cannot fail with
    // it: a reader whose counts did not load can still open the catalog.
    work: Promise.resolve(ready(work())),
    categories: guardSection(
      countsP.then((sd) =>
        mapReady(sd, (c) =>
          c.categories.length === 0
            ? // Not a ring drawn over nothing (A-R12). The reason names the
              // WINDOW rather than the table, because an empty window is the
              // likely cause and it is the one a reader can act on.
              (empty("no_match") as never)
            : categories(c, rangeLabel),
        ),
      ),
      "retryMenu",
    ),
  }
}

export async function getMenuHubSections(
  input: MenuHubInput,
  rangeLabel: string,
): Promise<MenuHubSections> {
  return awaitSections(getMenuHubSectionPromises(input, rangeLabel))
}
