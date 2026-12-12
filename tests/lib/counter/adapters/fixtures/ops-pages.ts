/*
 * Rich fixtures for the Operations hub, Product usage and Packaging adapters:
 * a fake database answer per query, keyed on what the query reads (Prisma
 * delegate, or the raw SQL's text), shared by `ops-pages-saved.test.ts`.
 *
 * Each `install*` takes the mocked `prisma` (and the other mocked modules) and
 * points every query the page can run at its fixture rows. The values are
 * chosen to exercise every branch the sections print: a stale area and a
 * never-touched one, folded vendor spellings, a purchased-only ingredient
 * that needs a name, a sub-recipe walk, logged waste of every class, a
 * container that disagrees with its invoices by more than the band, and so on.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyMock = any

const sqlText = (q: unknown): string => {
  if (Array.isArray(q)) return q.join(" ? ")
  if (q && typeof q === "object" && "strings" in (q as object)) {
    return ((q as { strings: string[] }).strings ?? []).join(" ? ")
  }
  return String(q)
}

/* ── Operations hub ────────────────────────────────────────────────────── */

export const OPS_VENDORS = [
  { vendorName: "Sysco Los Angeles" },
  { vendorName: "SYSCO LOS ANGELES " },
  { vendorName: "Restaurant Depot" },
  { vendorName: "Jetro / Restaurant Depot" },
  { vendorName: "Smart & Final" },
]

export function installOperations(prisma: AnyMock) {
  prisma.invoice.count.mockResolvedValue(3)
  prisma.invoice.aggregate.mockResolvedValue({ _sum: { totalAmount: 18141.73 } })
  prisma.invoice.findFirst.mockResolvedValue({ invoiceDate: new Date(Date.UTC(2026, 7, 20)) })
  prisma.invoice.findMany.mockResolvedValue(OPS_VENDORS)
  prisma.canonicalIngredient.findFirst.mockResolvedValue({ updatedAt: new Date("2026-08-22T17:03:11.250Z") })
  prisma.recipe.count.mockResolvedValue(34)
  prisma.recipe.findFirst.mockResolvedValue({ updatedAt: new Date("2026-05-03T09:00:00.000Z") })
  prisma.stockCount.groupBy.mockResolvedValue([
    { status: "IN_PROGRESS", _count: { _all: 4 }, _max: { createdAt: new Date("2026-05-12T20:15:00.000Z") } },
    { status: "COMPLETED", _count: { _all: 1 }, _max: { createdAt: new Date("2026-04-30T20:15:00.000Z") } },
  ])
  prisma.stockCountLine.count.mockResolvedValue(812)
  prisma.$queryRaw.mockImplementation(async (q: unknown) => {
    const t = sqlText(q)
    if (t.includes("DISTINCT")) return OPS_VENDORS
    if (t.includes("COUNT(*)")) return [{ n: 57 }]
    if (t.includes("ci.category")) return [{ spend: 1534.21 }]
    if (t.includes("extendedPrice")) return [{ spend: 16412.08 }]
    throw new Error(`unexpected raw query: ${t}`)
  })
}

/* ── Product usage ─────────────────────────────────────────────────────── */

const line = (kind: string, refId: string, name: string, lineCost: number, quantity = 1, missingCost = false) => ({
  kind,
  refId,
  name,
  lineCost,
  quantity,
  missingCost,
})

/** Three menu recipes, one built from a sub-recipe, one with a missing cost. */
export const USAGE_COSTS = new Map<string, { lines: ReturnType<typeof line>[] }>([
  ["r_slider", { lines: [line("ingredient", "ci_beef", "ground beef", 0.91), line("ingredient", "ci_bun", "potato roll", 0.23), line("recipe", "r_sauce", "sauce", 0, 0.5)] }],
  ["r_combo", { lines: [line("recipe", "r_slider", "slider", 0, 2), line("ingredient", "ci_fry", "fries", 0.37), line("ingredient", "ci_mystery", "mystery", 0, 1, true)] }],
  ["r_sauce", { lines: [line("ingredient", "ci_mayo", "mayonnaise", 0.11), line("ingredient", "ci_ketchup", "ketchup", 0.07)] }],
])

export const USAGE_NAMES = [
  { id: "ci_cups", name: "cup 16oz paper" },
  { id: "ci_gloves", name: "gloves nitrile large" },
  { id: "ci_beef", name: "ground beef" },
]

export function installUsage(prisma: AnyMock, batchRecipeCosts: AnyMock) {
  batchRecipeCosts.mockResolvedValue(USAGE_COSTS)
  prisma.canonicalIngredient.findMany.mockImplementation(async (args: { where: { id: { in: string[] } } }) =>
    USAGE_NAMES.filter((n) => args.where.id.in.includes(n.id)),
  )
  prisma.$queryRaw.mockImplementation(async (q: unknown) => {
    const t = sqlText(q)
    if (t.includes('"InventoryAdjustment"')) {
      return [
        { reason: "DROPPED", qty: 3.5, cost: 1.25 },
        { reason: "EXPIRY", qty: 2, cost: 4.1 },
        { reason: "THEFT", qty: 1, cost: 9.99 },
        { reason: "SUPPLIER_RETURN", qty: 6, cost: 0.5 },
        { reason: "OTHER", qty: -2, cost: null },
      ]
    }
    if (t.includes('d."recipeId" AS rid')) {
      return [
        { rid: "r_combo", units: "212.000000000000" },
        { rid: "r_ghost", units: "4" },
        { rid: "r_slider", units: "1531.5" },
      ]
    }
    if (t.includes('SUM(c."lineCost"::numeric)')) {
      return [
        { d: new Date(Date.UTC(2026, 7, 18)), v: "512.330000000000" },
        { d: new Date(Date.UTC(2026, 7, 19)), v: "498.1" },
        { d: new Date(Date.UTC(2026, 7, 21)), v: "731.04" },
      ]
    }
    // Purchased: exact numeric sums, sent back as text.
    if (t.includes("AS cid")) {
      return [
        { cid: "ci_beef", spend: "2150.40000000000" },
        { cid: "ci_bun", spend: "301.25" },
        { cid: "ci_cups", spend: "880" },
        { cid: "ci_gloves", spend: "120.5" },
        { cid: "ci_orphan", spend: "12" },
      ]
    }
    if (t.includes('i."invoiceDate" AS d')) {
      return [
        { d: new Date(Date.UTC(2026, 7, 19)), v: "1800.15" },
        { d: new Date(Date.UTC(2026, 7, 20)), v: "1664" },
      ]
    }
    throw new Error(`unexpected raw query: ${t}`)
  })
}

/* ── Packaging ─────────────────────────────────────────────────────────── */

export function installPackaging(prisma: AnyMock, getAccountStoreRows: AnyMock) {
  getAccountStoreRows.mockResolvedValue([
    { id: "s1", name: "Hollywood" },
    { id: "s2", name: "Glendale" },
  ])
  prisma.otterOrder.groupBy.mockResolvedValue([
    { fulfillmentMode: "DELIVERY", _count: { _all: 812 } },
    { fulfillmentMode: "PICKUP", _count: { _all: 233 } },
    { fulfillmentMode: "DINE_IN", _count: { _all: 401 } },
    { fulfillmentMode: null, _count: { _all: 3 } },
  ])
  prisma.otterOrder.findMany.mockResolvedValue([
    {
      id: "o1",
      externalDisplayId: "A1",
      storeId: "s1",
      platform: "ubereats",
      referenceTimeLocal: new Date("2026-08-20T19:00:00Z"),
      fulfillmentMode: "DELIVERY",
      items: [{ name: "Slider", quantity: 2, subItems: [] }],
    },
  ])
  prisma.invoiceLineItem.findMany.mockResolvedValue([
    { quantity: 3, unit: "CS", packSize: 1, unitSize: 200, unitSizeUom: "CT", extendedPrice: 96.3, canonicalIngredient: { name: "container foam 6x6x3 medium hinged square" } },
    { quantity: 10, unit: "CS", packSize: 1, unitSize: 150, unitSizeUom: "CT", extendedPrice: 410.55, canonicalIngredient: { name: "container foam hinged white 9x6.5x2.5" } },
    { quantity: 4, unit: "CS", packSize: 2, unitSize: 250, unitSizeUom: "CT", extendedPrice: 140.12, canonicalIngredient: { name: "container foam 1-compartment bagged" } },
  ])
  prisma.$queryRaw.mockImplementation(async (q: unknown) => {
    const t = sqlText(q)
    if (t.includes("dine_in_orders")) {
      return [
        { fulfillmentMode: "DINE_IN", items: [{ name: "Slider", quantity: 2, subItems: [] }, { name: "Fries", quantity: 1, subItems: [] }], occurrences: BigInt(120) },
        { fulfillmentMode: "DINE_IN", items: [{ name: "Combo", quantity: 1, subItems: [{ name: "Fries", quantity: 1, subHeader: null }] }], occurrences: 281 },
      ]
    }
    if (t.includes('d."itemName" AS "itemName"')) {
      return [
        { itemName: "Packaging - 1-compartment", qtySold: "980", lineCost: "176.4", partialCost: false },
        { itemName: "Packaging - 9x6", qtySold: "1610.000000000000", lineCost: "434.7", partialCost: true },
        { itemName: "Packaging - bag", qtySold: "1000", lineCost: "50" },
        { itemName: "Packaging - medium 6x6", qtySold: "2171.5", lineCost: "347.44", partialCost: false },
      ]
    }
    if (t.includes('SUM(d."lineCost"::numeric)::text AS "lineCost"')) return [{ lineCost: "41236.880000000000" }]
    throw new Error(`unexpected raw query: ${t}`)
  })
}
