// The Matcher: which of the owner's items an unlinked invoice line looks like,
// and whether one click may link it. Pure logic first, then the adapter's
// tenancy and query count, then the one write.

import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("@/lib/prisma", () => ({
  prisma: {
    canonicalIngredient: { findMany: vi.fn(), findFirst: vi.fn() },
    invoiceLineItem: { findMany: vi.fn() },
    ingredientMatchDecision: { findMany: vi.fn() },
    recipeIngredient: { findMany: vi.fn() },
    stockCountLine: { findMany: vi.fn(), count: vi.fn() },
    ingredientSkuMatch: { findMany: vi.fn() },
    invoice: { findMany: vi.fn() },
    $queryRaw: vi.fn(),
  },
}))
vi.mock("@/lib/account-stores", () => ({ getScopedStores: vi.fn() }))
vi.mock("@/lib/recipe-cost", () => ({ batchRecipeCosts: vi.fn() }))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), unstable_cache: (f: unknown) => f }))
vi.mock("@/lib/counter/actions/ingredient-match", () => ({ acceptClusterMatch: vi.fn() }))

import { prisma } from "@/lib/prisma"
import { revalidatePath } from "next/cache"
import { acceptClusterMatch } from "@/lib/counter/actions/ingredient-match"
import {
  HELD_PCT,
  answerOf,
  buildDive,
  buildShelf,
  classifyCandidate,
  groupUnlinked,
  linkTargets,
  matcherPhoto,
  monthKeys,
  nameScore,
  nameTokens,
  perUnitText,
  proposeMatches,
  summaryOf,
  wordWeights,
  type MatcherItem,
  type MatcherLine,
} from "@/lib/counter/matcher"
import { getMatcherSectionPromises } from "@/lib/counter/adapters/matcher"
import { linkMatcherLines } from "@/lib/counter/actions/matcher"
import type { PricedReading } from "@/lib/counter/price-move"

const asMock = (fn: unknown) => fn as ReturnType<typeof vi.fn>

const TODAY = new Date("2026-12-14T20:00:00Z")
const VOLUME_SINCE = new Date("2026-11-14T00:00:00Z")
const day = (iso: string) => new Date(`${iso}T00:00:00Z`)

let n = 0
function line(p: Partial<MatcherLine> & { vendor: string; date: string; store?: string | null }): MatcherLine {
  n++
  return {
    id: p.id ?? `li_${n}`,
    canonicalIngredientId: p.canonicalIngredientId ?? null,
    sku: p.sku ?? null,
    productName: p.productName ?? "thing",
    quantity: p.quantity ?? 1,
    unit: p.unit ?? "CS",
    packSize: p.packSize ?? null,
    unitSize: p.unitSize ?? null,
    unitSizeUom: p.unitSizeUom ?? null,
    unitPrice: p.unitPrice ?? p.extendedPrice ?? 0,
    extendedPrice: p.extendedPrice ?? 0,
    matchSource: p.matchSource ?? null,
    matchedAt: p.matchedAt ?? null,
    invoice: { invoiceDate: day(p.date), vendorName: p.vendor, storeId: p.store === undefined ? "st_vn" : p.store },
  }
}

const ITEMS: MatcherItem[] = [
  { id: "liner", name: "can liner 40 x 46 1.5 mil black", category: "Paper", recipeUnit: "each" },
  { id: "ketchup", name: "ketchup packets", category: "Dry", recipeUnit: "g" },
  { id: "tomato", name: "tomato", category: "Produce", recipeUnit: "lb" },
  { id: "gloves", name: "gloves black nitrile", category: "Paper", recipeUnit: "each" },
  { id: "fuel", name: "fuel surcharge", category: null, recipeUnit: null },
]

function linkedFixture(): MatcherLine[] {
  const liner = (date: string, price: number) =>
    line({ canonicalIngredientId: "liner", vendor: "Individual FoodService", sku: "30819", productName: "CAN LINER 40X46 1.5MIL BLK", date, packSize: 100, unitSize: 1, unitSizeUom: "EA", extendedPrice: price })
  const ketchup = (date: string, price: number) =>
    line({ canonicalIngredientId: "ketchup", vendor: "Individual FoodService", sku: "K1", productName: "KETCHUP PACKET 9G", date, packSize: 1000, unitSize: 9, unitSizeUom: "G", extendedPrice: price })
  const tomato = (date: string, price: number) =>
    line({ canonicalIngredientId: "tomato", vendor: "Sysco Los Angeles", sku: "T1", productName: "TOMATO 5X6 25LB", date, packSize: 1, unitSize: 25, unitSizeUom: "LB", extendedPrice: price })
  const gloves = (vendor: string, date: string, price: number) =>
    line({ canonicalIngredientId: "gloves", vendor, sku: `G-${vendor}`, productName: "GLOVE NITRILE BLACK L", date, packSize: 1000, unitSize: 1, unitSizeUom: "EA", extendedPrice: price })
  return [
    liner("2026-09-05", 48.68),
    liner("2026-10-03", 49.63),
    liner("2026-11-02", 51.76),
    liner("2026-11-19", 51.76),
    ketchup("2026-09-10", 26.07),
    ketchup("2026-10-10", 27.0),
    ketchup("2026-11-10", 27.5),
    tomato("2026-09-12", 37.93),
    tomato("2026-10-12", 50.48),
    tomato("2026-11-12", 85.42),
    gloves("Sysco Los Angeles", "2026-10-01", 37.99),
    gloves("Sysco Los Angeles", "2026-11-01", 37.99),
    gloves("Individual FoodService", "2026-11-20", 44.67),
  ]
}

function unlinkedFixture(): MatcherLine[] {
  return [
    // A cheaper liner from a new vendor, no part number, two stores and one with none.
    line({ id: "k1", vendor: "Kevidko", productName: "Black premium eco trash can liner", date: "2026-12-07", packSize: 5, unitSize: 20, unitSizeUom: "EA", extendedPrice: 32.92, store: "st_vn" }),
    line({ id: "k2", vendor: "Kevidko", productName: "Black premium eco trash can liner", date: "2026-11-24", packSize: 5, unitSize: 20, unitSizeUom: "EA", extendedPrice: 33.0, store: "st_gl" }),
    line({ id: "k3", vendor: "Kevidko", productName: "Black premium eco trash can liner", date: "2026-11-25", packSize: 5, unitSize: 20, unitSizeUom: "EA", extendedPrice: 33.0, store: null }),
    // Ketchup at about four times the price per gram: a pack read wrong.
    line({ id: "h1", vendor: "Kevidko", sku: "HZ7", productName: "Heinz ketchup packets", date: "2026-12-04", packSize: 500, unitSize: 7, unitSizeUom: "G", extendedPrice: 45 }),
    // Tomatoes by the case with no weight: can't be priced per pound.
    line({ id: "v1", vendor: "VITCO FOOD SERVICE", sku: "15001", productName: "Tomatoes 5x5 2 layer", date: "2026-12-08", unit: "CS", extendedPrice: 84.36 }),
    // A clear liner: the words agree, the colour does not.
    line({ id: "c1", vendor: "Kevidko", productName: "Can liner clear 55 gal", date: "2026-12-07", packSize: 1, unitSize: 100, unitSizeUom: "EA", extendedPrice: 40 }),
    // Nothing like any item.
    line({ id: "m1", vendor: "VITCO FOOD SERVICE", productName: "Mango puree frozen", date: "2026-12-01", extendedPrice: 61.5 }),
    // A fee.
    line({ id: "f1", vendor: "Sysco Los Angeles", productName: "Fuel surcharge", date: "2026-12-01", extendedPrice: 7.5 }),
  ]
}

const blackOrClear = (a: string, b: string) => {
  const colour = (s: string) => (/\b(black|blk)\b/i.test(s) ? "black" : /\b(clear|clr)\b/i.test(s) ? "clear" : null)
  const x = colour(a)
  const y = colour(b)
  return !!x && !!y && x !== y
}

function propose() {
  return proposeMatches({
    items: ITEMS,
    linked: linkedFixture(),
    unlinked: unlinkedFixture(),
    suggestions: [],
    volumeSince: VOLUME_SINCE,
    conflict: blackOrClear,
  })
}

describe("matcher · names", () => {
  it("drops sizes and pack words and folds plurals", () => {
    expect([...nameTokens("Tomatoes 5x5 2 layer")]).toEqual(["tomato", "layer"])
    expect([...nameTokens("CAN LINER 40X46 1.5MIL BLK")]).toEqual(["can", "liner", "blk"])
  })

  it("scores a longer spelling of the same product above an unrelated one", () => {
    const docs = [nameTokens("ketchup packets"), nameTokens("tomato"), nameTokens("Heinz ketchup packets")]
    const w = wordWeights(docs)
    const heinz = nameTokens("Heinz ketchup packets")
    expect(nameScore(heinz, nameTokens("ketchup packets"), w)).toBeGreaterThan(0.6)
    expect(nameScore(heinz, nameTokens("tomato"), w)).toBe(0)
  })
})

describe("matcher · the 40% rule", () => {
  const r = (cost: number, at = "2026-12-01"): PricedReading => ({ at: day(at), cost, qty: 1, key: "x", shape: 1 })

  it("is a named constant at 40%", () => {
    expect(HELD_PCT).toBe(0.4)
  })

  it("links inside the limit and holds past it", () => {
    expect(classifyCandidate({ readings: [r(1.39)], usual: 1, unit: "lb" }).status).toBe("link")
    expect(classifyCandidate({ readings: [r(0.61)], usual: 1, unit: "lb" }).status).toBe("link")
    const held = classifyCandidate({ readings: [r(1.41)], usual: 1, unit: "lb" })
    expect(held.status).toBe("held")
    expect(held.problem).toMatch(/40% limit/)
    expect(classifyCandidate({ readings: [r(0.59)], usual: 1, unit: "lb" }).status).toBe("held")
  })

  it("holds a look-alike whose own invoices disagree about the pack", () => {
    const v = classifyCandidate({ readings: [r(1, "2026-11-01"), r(2, "2026-12-01")], usual: 1.5, unit: "lb" })
    expect(v.status).toBe("held")
    expect(v.problem).toMatch(/read more than one way/)
  })

  it("asks a question when the line cannot be priced per unit", () => {
    const v = classifyCandidate({ readings: [], usual: 3.4, unit: "lb" })
    expect(v).toMatchObject({ status: "question", price: null })
    expect(v.problem).toMatch(/a pound/)
  })
})

describe("matcher · proposals", () => {
  it("pairs each look-alike with the right item and the right verdict", () => {
    const p = propose()
    const byGroup = new Map(p.candidates.map((c) => [c.group.name, c]))

    const liner = byGroup.get("Black premium eco trash can liner")!
    expect(liner.itemId).toBe("liner")
    expect(liner.status).toBe("link")
    // 32.92 per 100 against IFS's usual ~49.6¢: about a third less.
    expect(liner.price).toBeCloseTo(0.3292, 4)
    expect(liner.diff!).toBeLessThan(-0.3)
    expect(liner.diff!).toBeGreaterThan(-HELD_PCT)

    const ketchup = byGroup.get("Heinz ketchup packets")!
    expect(ketchup.itemId).toBe("ketchup")
    expect(ketchup.status).toBe("held")

    const tomato = byGroup.get("Tomatoes 5x5 2 layer")!
    expect(tomato.itemId).toBe("tomato")
    expect(tomato.status).toBe("question")
  })

  it("never proposes a fee, a fee item, a vetoed colour or a product like nothing", () => {
    const p = propose()
    expect(p.fees.map((f) => f.id)).toEqual(["f1"])
    expect(p.candidates.some((c) => c.itemId === "fuel")).toBe(false)
    expect(p.newProducts.map((g) => g.name).sort()).toEqual(["Can liner clear 55 gal", "Mango puree frozen"])
  })

  it("a ladder suggestion lifts a near miss over the bar, never a stranger", () => {
    const unlinked = [line({ id: "s1", vendor: "Kevidko", productName: "Nitrile exam glove", date: "2026-12-02", packSize: 1000, unitSize: 1, unitSizeUom: "EA", extendedPrice: 48.76 })]
    const base = { items: ITEMS, linked: linkedFixture(), unlinked, volumeSince: VOLUME_SINCE }
    const without = proposeMatches({ ...base, suggestions: [] })
    const withIt = proposeMatches({ ...base, suggestions: [{ groupKey: "Kevidko::name::nitrile exam glove", canonicalIngredientId: "gloves", score: 0.6 }] })
    const stranger = proposeMatches({ ...base, suggestions: [{ groupKey: "Kevidko::name::nitrile exam glove", canonicalIngredientId: "tomato", score: 0.9 }] })
    expect(withIt.candidates[0]?.itemId ?? null).toBe("gloves")
    expect(withIt.candidates[0]?.suggested).toBe(true)
    expect(stranger.candidates.some((c) => c.itemId === "tomato")).toBe(false)
    // Whatever the words alone decided, the suggestion never made it worse.
    expect(without.candidates.every((c) => c.itemId === "gloves")).toBe(true)
  })
})

describe("matcher · model-read suggestions", () => {
  // The real miss this rule exists for: a vendor's spelling shares one word
  // with the item ("gloves"), far under the word bar on its own.
  const unlinked = [line({ id: "m1", vendor: "Kevidko", productName: "Large 3.5 mil soft PF gloves", date: "2026-12-02", packSize: 1000, unitSize: 1, unitSizeUom: "EA", extendedPrice: 48.76 })]
  const base = { items: ITEMS, linked: linkedFixture(), unlinked, volumeSince: VOLUME_SINCE }
  const key = "Kevidko::name::large 3.5 mil soft pf gloves"

  it("a model-read suggestion is proposed where the words alone fall short", () => {
    expect(proposeMatches({ ...base, suggestions: [] }).candidates).toHaveLength(0)
    const got = proposeMatches({ ...base, suggestions: [{ groupKey: key, canonicalIngredientId: "gloves", score: 0.58, layer: "suggest-llm" }] })
    expect(got.candidates[0]?.itemId).toBe("gloves")
  })

  it("a nearest-vector suggestion does not get the same trust, nor one under the floor", () => {
    expect(proposeMatches({ ...base, suggestions: [{ groupKey: key, canonicalIngredientId: "gloves", score: 0.58, layer: "suggest-vector" }] }).candidates).toHaveLength(0)
    expect(proposeMatches({ ...base, suggestions: [{ groupKey: key, canonicalIngredientId: "gloves", score: 0.3, layer: "suggest-llm" }] }).candidates).toHaveLength(0)
  })

  it("a model-read suggestion for an item sharing no word is not proposed", () => {
    expect(proposeMatches({ ...base, suggestions: [{ groupKey: key, canonicalIngredientId: "tomato", score: 0.9, layer: "suggest-llm" }] }).candidates.some((c) => c.itemId === "tomato")).toBe(false)
  })
})

describe("matcher · links that would reach further than the click", () => {
  it("a name another vendor also bills is a question, not a one-click link", () => {
    const mk = (id: string, vendor: string) => line({ id, vendor, productName: "Gloves black nitrile", date: "2026-12-02", packSize: 1000, unitSize: 1, unitSizeUom: "EA", extendedPrice: 38 })
    const alone = proposeMatches({ items: ITEMS, linked: linkedFixture(), unlinked: [mk("n1", "Kevidko")], suggestions: [], volumeSince: VOLUME_SINCE })
    const shared = proposeMatches({ items: ITEMS, linked: linkedFixture(), unlinked: [mk("n1", "Kevidko"), mk("n2", "Vitco")], suggestions: [], volumeSince: VOLUME_SINCE })
    expect(alone.candidates.map((c) => c.status)).toEqual(["link"])
    expect(shared.candidates.every((c) => c.status === "question")).toBe(true)
  })

  it("a code that is only spaces is left for the inbox", () => {
    const g = groupUnlinked([line({ id: "b1", vendor: "Kevidko", sku: "  ", productName: "Blank code thing", date: "2026-12-01" })]).groups[0]
    expect(linkTargets(g)).toEqual({ lineIds: [], storeless: 1 })
  })
})

describe("matcher · what one click sends", () => {
  it("one line per part-number spelling when the line has one", () => {
    const g = groupUnlinked([
      line({ id: "a", vendor: "Sysco", sku: "99", productName: "Syrup Sprite 5 gal", date: "2026-12-01" }),
      line({ id: "b", vendor: "SYSCO", sku: "99", productName: "SYRUP SPRITE BIB", date: "2026-12-02", store: "st_gl" }),
    ]).groups
    expect(g).toHaveLength(1)
    expect(linkTargets(g[0])).toEqual({ lineIds: ["a"], storeless: 0 })
  })

  it("one line per store and spelling without one, and storeless lines are left out", () => {
    const p = propose()
    const liner = p.candidates.find((c) => c.itemId === "liner")!
    expect(liner.lineIds.sort()).toEqual(["k1", "k2"])
    expect(liner.storeless).toBe(1)
  })
})

describe("matcher · shelf", () => {
  it("puts items with something to decide first, then items bought from two vendors", () => {
    const p = propose()
    const shelf = buildShelf(ITEMS, p, linkedFixture())
    const kinds = shelf.map((s) => s.kind)
    expect(kinds.slice(0, 3)).toEqual(["decide", "decide", "decide"])
    expect(shelf.find((s) => s.id === "gloves")!.kind).toBe("compare")
    expect(shelf.some((s) => s.id === "fuel")).toBe(false)
    const liner = shelf.find((s) => s.id === "liner")!
    expect(liner.tags.map((t) => t.kind)).toEqual(["linked", "link"])
    expect(liner.tags[1].text).toMatch(/^Kevidko, \d+% less$/)
    expect(shelf.find((s) => s.id === "ketchup")!.tags[1].text).toMatch(/^Kevidko held/)
  })

  it("pictures by name, and none for an item it has no picture for", () => {
    expect(matcherPhoto("can liner 40 x 46 black")).toBe("/matcher/liner.webp")
    expect(matcherPhoto("packer onion sweet fresh")).toBe("/ingredient-photos/sweet-onion-thumb.webp")
    expect(matcherPhoto("mayonnaise banquet")).toBeNull()
  })
})

describe("matcher · deep dive", () => {
  it("draws linked and look-alike prices by month and names the cheapest", () => {
    const p = propose()
    const prices = p.prices.get("liner")!
    const dive = buildDive({
      item: ITEMS[0],
      unit: prices.unit,
      usual: prices.usual,
      lines: linkedFixture().filter((l) => l.canonicalIngredientId === "liner"),
      candidates: p.candidates.filter((c) => c.itemId === "liner"),
      day: day("2026-12-14"),
      uses: ["Cleaning"],
      onHand: [],
    })
    expect(dive.months).toEqual(["Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"])
    expect(dive.series.map((s) => s.kind)).toEqual(["linked", "link"])
    expect(dive.cheapest).toMatchObject({ vendor: "Kevidko", kind: "link" })
    expect(dive.vendors.find((v) => v.cheapest)!.vendor).toBe("Kevidko")
    expect(dive.insight).toMatch(/^Individual FoodService went from 49¢ each in Sep to 52¢ in Nov, up \d+%\. Kevidko is 33¢/)
    expect(dive.spend[6]).toBe(0)
    expect(dive.spend[5]).toBeCloseTo(103.52, 2)
  })

  it("covers seven months ending this month", () => {
    expect(monthKeys(day("2026-02-03"))).toEqual(["2025-08", "2025-09", "2025-10", "2025-11", "2025-12", "2026-01", "2026-02"])
  })
})

describe("matcher · the answer", () => {
  it("says how many lines, how many dollars, what can be paired and what needs the owner", () => {
    const p = propose()
    const s = summaryOf(unlinkedFixture(), p)
    expect(s.unlinkedLines).toBe(8)
    expect(s.feeLines).toBe(1)
    expect(answerOf(s)).toMatch(/^8 lines worth \$\d[\d,]* from the last 120 days are not linked/)
    expect(answerOf(s)).toMatch(/1 held for a price check and 1 with a question need you first/)
    expect(perUnitText(0.038)).toBe("3.8¢")
    expect(perUnitText(4.6)).toBe("$4.60")
  })
})

/* -- the adapter ------------------------------------------------------- */

describe("matcher adapter · tenancy and query count", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    asMock(prisma.canonicalIngredient.findMany).mockResolvedValue(ITEMS.map((i) => ({ ...i, skuMatches: [] })))
    asMock(prisma.invoiceLineItem.findMany).mockImplementation(async (args: { where: { canonicalIngredientId: unknown } }) => {
      const w = args.where.canonicalIngredientId
      if (w === null) return unlinkedFixture()
      if (typeof w === "string") return linkedFixture().filter((l) => l.canonicalIngredientId === w)
      // The shelf's one window read: no `canonicalIngredientId` filter, both kinds back.
      if (w === undefined) return [...linkedFixture(), ...unlinkedFixture()]
      return linkedFixture()
    })
    asMock(prisma.ingredientMatchDecision.findMany).mockResolvedValue([])
    asMock(prisma.invoice.findMany).mockResolvedValue([])
    asMock(prisma.recipeIngredient.findMany).mockResolvedValue([{ recipe: { itemName: "Cleaning kit" } }])
    asMock(prisma.stockCountLine.findMany).mockResolvedValue([
      { qtyInRecipeUnit: 300, stockCount: { countedAt: day("2026-12-10"), store: { name: "Chris N Eddys - Van Nuys" } } },
    ])
  })

  it("filters every read by the account and makes eight of them (one window read for linked and unlinked lines)", async () => {
    const s = getMatcherSectionPromises({ accountId: "acct_ours", itemId: "liner", today: TODAY })
    const [head, shelf, dive] = await Promise.all([s.head, s.shelf, s.dive])
    expect(head.status).toBe("ready")
    expect(shelf.status).toBe("ready")
    expect(dive.status).toBe("ready")

    const calls = [
      ...asMock(prisma.canonicalIngredient.findMany).mock.calls,
      ...asMock(prisma.invoiceLineItem.findMany).mock.calls,
      ...asMock(prisma.ingredientMatchDecision.findMany).mock.calls,
      ...asMock(prisma.recipeIngredient.findMany).mock.calls,
      ...asMock(prisma.stockCountLine.findMany).mock.calls,
      ...asMock(prisma.invoice.findMany).mock.calls,
    ]
    // Six for the shelf and dive, plus the automatic links list and the statement check.
    expect(calls).toHaveLength(8)
    for (const [args] of calls) {
      const w = JSON.stringify(args.where)
      expect(w).toContain('"accountId":"acct_ours"')
    }
    // Invoice lines reach the account through their invoice.
    for (const [args] of asMock(prisma.invoiceLineItem.findMany).mock.calls) {
      expect(args.where.invoice.accountId).toBe("acct_ours")
    }
    // The count lines through both their ingredient and their store.
    const [countArgs] = asMock(prisma.stockCountLine.findMany).mock.calls[0]
    expect(countArgs.where.canonicalIngredient.accountId).toBe("acct_ours")
    expect(countArgs.where.stockCount.store.accountId).toBe("acct_ours")

    if (dive.status !== "ready") throw new Error("dive")
    expect(dive.data.onHand).toEqual([{ store: "Van Nuys", qty: 300, at: "Dec 10" }])
    expect(dive.data.uses).toEqual(["Cleaning kit"])
  })

  it("splits the one window read into the same linked and unlinked sets the two reads gave", async () => {
    const s = getMatcherSectionPromises({ accountId: "acct_ours", itemId: null, today: TODAY })
    const head = await s.head
    if (head.status !== "ready") throw new Error("head")
    expect(head.data.summary.unlinkedLines).toBe(unlinkedFixture().length)
    const shelfReads = asMock(prisma.invoiceLineItem.findMany).mock.calls.filter(
      ([a]) => a.where.canonicalIngredientId === undefined,
    )
    expect(shelfReads).toHaveLength(1)
  })

  it("loads nothing for an item that is not this account's", async () => {
    const s = getMatcherSectionPromises({ accountId: "acct_ours", itemId: "someone_elses", today: TODAY })
    const dive = await s.dive
    expect(dive.status).toBe("empty")
  })
})

/* -- the write ---------------------------------------------------------- */

describe("matcher action · link", () => {
  beforeEach(() => vi.clearAllMocks())

  it("goes through the review inbox's accept and revalidates the Matcher once", async () => {
    asMock(acceptClusterMatch).mockResolvedValue({ ok: true, backfilled: 3 })
    const r = await linkMatcherLines({ itemId: "liner", lineIds: ["k1", "k2", "k1"] })
    expect(r).toEqual({ ok: true, linked: 3 })
    expect(acceptClusterMatch).toHaveBeenCalledTimes(1)
    expect(acceptClusterMatch).toHaveBeenCalledWith({ lineIds: ["k1", "k2"], canonicalIngredientId: "liner" })
    expect(asMock(revalidatePath).mock.calls.map((c) => c[0])).toEqual([
      "/dashboard/admin/monitoring/agents/matcher",
      "/m/monitoring/agents/matcher",
    ])
  })

  it("refuses an empty click and passes a refusal through without revalidating", async () => {
    expect(await linkMatcherLines({ itemId: "liner", lineIds: [] })).toMatchObject({ ok: false })
    asMock(acceptClusterMatch).mockResolvedValue({ ok: false, error: "Ingredient not found" })
    expect(await linkMatcherLines({ itemId: "x", lineIds: ["k1"] })).toEqual({ ok: false, error: "Ingredient not found" })
    expect(revalidatePath).not.toHaveBeenCalled()
  })
})
