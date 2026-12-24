// The vendor basket, and which invoice its prices come from.
//
// The SQL returns one row per RAW vendor spelling, each already carrying that
// spelling's newest line. The fold onto normalized vendor names then kept whichever row had the most
// invoices behind it, which throws that recency away. When a vendor bills
// under two spellings and the rarer one carries the more recent invoice, the
// older price is presented as current — as `mine` on the page, and as the
// `cheapest` that the gap percentage is measured against.

import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("@/lib/prisma", () => ({
  prisma: { invoice: { findMany: vi.fn() }, invoiceLineItem: { findMany: vi.fn() }, canonicalIngredient: { findMany: vi.fn() }, countItem: { findMany: vi.fn() }, $queryRaw: vi.fn() },
}))
vi.mock("@/lib/account-stores", () => ({ getScopedStores: vi.fn() }))
// `vendor.ts` imports `displayName` from `adapters/vendors.ts` (the list-page
// adapter), which reads `BASKET_FLAT_PCT`/`BASKET_WEEKS` at module scope —
// so the mock has to carry those alongside the mocked function, not just the
// one export this file calls directly.
vi.mock("@/lib/counter/vendor-basket", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/counter/vendor-basket")>()),
  getVendorBasketTrends: vi.fn(),
}))

import { prisma } from "@/lib/prisma"
import { getScopedStores } from "@/lib/account-stores"
import { getVendorBasketTrends } from "@/lib/counter/vendor-basket"
import { getVendorSectionPromises } from "@/lib/counter/adapters/vendor"
import { hasData } from "@/lib/counter/section-data"

const range = { start: new Date(2026, 7, 1), end: new Date(2026, 7, 31) }

function invoice(id: string, vendorName: string, day: string, totalAmount = 1_000) {
  return {
    id,
    vendorName,
    totalAmount,
    subtotal: totalAmount,
    invoiceDate: new Date(`${day}T00:00:00.000Z`),
    status: "APPROVED",
    storeId: "holly",
    invoiceNumber: id,
    pdfBlobPathname: null,
    lineItems: [],
  }
}

/** The newest line one RAW spelling billed for beef, as the basket query returns it. */
function priced(vendor: string, unitPrice: number, last: string, line: object = {}) {
  return {
    cid: "ci_beef",
    name: "Ground beef",
    vendor,
    sku: null,
    productName: "GROUND BEEF",
    quantity: 10,
    unit: "LB",
    packSize: null,
    unitSize: null,
    unitSizeUom: null,
    unitPrice,
    extendedPrice: unitPrice * 10,
    last: new Date(`${last}T00:00:00.000Z`),
    ...line,
  }
}
/** A case of `packs` x `size` lb. */
const aCase = (packs: number, size: number) => ({ unit: "CS", packSize: packs, unitSize: size, unitSizeUom: "LB" })

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(getScopedStores).mockResolvedValue([{ id: "holly", name: "Hollywood" }] as never)
  vi.mocked(getVendorBasketTrends).mockResolvedValue({ trend: new Map() } as never)
  vi.mocked(prisma.invoiceLineItem.findMany).mockResolvedValue([] as never)
  vi.mocked(prisma.canonicalIngredient.findMany).mockResolvedValue([
    { id: "ci_beef", name: "Ground beef", recipeUnit: "lb", skuMatches: [] },
  ] as never)
  vi.mocked(prisma.countItem.findMany).mockResolvedValue([] as never)
  vi.mocked(prisma.invoice.findMany).mockResolvedValue([
    invoice("i1", "Sysco Los Angeles", "2026-08-10"),
  ] as never)
})

async function basketRow(rows: ReturnType<typeof priced>[]) {
  vi.mocked(prisma.$queryRaw).mockResolvedValue(rows as never)
  const s = getVendorSectionPromises({
    vendor: "Sysco",
    accountId: "acct_1",
    storeId: null,
    range,
    today: new Date(2026, 7, 31),
  })
  const basket = await s.basket
  if (!hasData(basket)) throw new Error("basket")
  return basket.data.rows[0]
}

describe("vendor basket — folding a vendor's spellings", () => {
  it("takes the price off the most recent invoice, not the commonest spelling", async () => {
    const row = await basketRow([
      // The everyday spelling, forty invoices, but none since June.
      priced("Sysco Los Angeles", 4.0, "2026-06-02"),
      // One invoice under a second spelling — and it is this month's price.
      priced("SYSCO CORP", 5.5, "2026-08-18"),
      // A row only appears in the basket once there is someone to compare to.
      priced("Restaurant Depot", 4.5, "2026-08-19"),
    ])
    // $4.00 was the June price. Sysco charges $5.50 now, which also flips the
    // gap: the page used to say Sysco was the cheaper of the two.
    expect(row.cells.mine).toBe("$5.50 a lb")
    expect(row.cells.best).toBe("$4.50 a lb")
  })

  it("measures the gap against another vendor's newest price too", async () => {
    const row = await basketRow([
      priced("Sysco Los Angeles", 5.0, "2026-08-18"),
      priced("Restaurant Depot", 4.0, "2026-05-01"),
      priced("RESTAURANT DEPOT INC", 2.5, "2026-08-20"),
    ])
    // Restaurant Depot's current price is $2.50, not the $4.00 it charged in
    // May under the spelling that appears more often.
    expect(row.cells.best).toBe("$2.50 a lb")
    expect(row.cells.who).toBe("Restaurant Depot")
  })

  it("still folds the spellings into one vendor", async () => {
    const row = await basketRow([
      priced("Sysco Los Angeles", 4.0, "2026-08-18"),
      priced("SYSCO CORP", 2.0, "2026-06-02"),
      priced("Restaurant Depot", 4.5, "2026-08-19"),
    ])
    // Sysco's own older spelling is not a rival vendor to undercut itself
    // with: the cheapest OTHER vendor is Restaurant Depot at $4.50.
    expect(row.cells.who).toBe("Restaurant Depot")
    expect(row.cells.best).toBe("$4.50 a lb")
    expect(row.cells.mine).toBe("$4.00 a lb")
  })
})

describe("vendor basket — a bigger case is not a dearer one", () => {
  it("compares by the pound when the cases differ", async () => {
    const row = await basketRow([
      priced("Sysco Los Angeles", 71.85, "2026-08-18", aCase(1, 50)),
      priced("Restaurant Depot", 45.55, "2026-08-19", aCase(1, 25)),
    ])
    // The bills print $71.85 against $45.55, which used to read 58% dearer.
    expect(row.cells).toMatchObject({ mine: "$1.44 a lb", best: "$1.82 a lb", gap: { v: "−21%", cls: "" } })
  })

  it("still says so when it does cost more", async () => {
    const row = await basketRow([
      priced("Sysco Los Angeles", 82, "2026-08-18", aCase(4, 10)),
      priced("Restaurant Depot", 38, "2026-08-19", aCase(2, 10)),
    ])
    expect(row.cells).toMatchObject({ mine: "$2.05 a lb", best: "$1.90 a lb", gap: { v: "+8%", cls: "hot" } })
  })

  it("gives no verdict when a bill does not say how much is in the case", async () => {
    const row = await basketRow([
      priced("Sysco Los Angeles", 71.85, "2026-08-18", { unit: "CS" }),
      priced("Restaurant Depot", 45.55, "2026-08-19", aCase(1, 25)),
    ])
    expect(row.cells).toMatchObject({ mine: "$71.85 a case", best: "$1.82 a lb", gap: "—" })
  })

  it("passes over a rival it can't convert for one it can", async () => {
    const row = await basketRow([
      priced("Sysco Los Angeles", 5, "2026-08-18"),
      priced("Premier Meats", 1, "2026-08-20", { unit: "CS" }),
      priced("Restaurant Depot", 4, "2026-08-19"),
    ])
    expect(row.cells).toMatchObject({ who: "Restaurant Depot", gap: { v: "+25%", cls: "hot" } })
  })
})
