// A bill that charged more than the bills around it, on its own page and on Prices.
import { beforeEach, expect, it, vi } from "vitest"

const db = vi.hoisted(() => ({
  store: { findMany: vi.fn(async () => [{ id: "hw", name: "Chris N Eddys - Hollywood", isActive: true }, { id: "gl", name: "Chris N Eddys - Glendale", isActive: true }, { id: "vn", name: "Chris N Eddys - Van Nuys", isActive: true }]) },
  countItem: { findMany: vi.fn(async () => []) },
  invoice: { findFirst: vi.fn() },
  canonicalIngredient: { findMany: vi.fn() },
  invoiceLineItem: { findMany: vi.fn() },
}))
vi.mock("@/lib/prisma", () => ({ prisma: db }))
vi.mock("@/lib/counter/today", () => ({ counterToday: () => new Date("2026-12-26T20:00:00.000Z") }))

import { getInvoiceSectionPromises } from "@/lib/counter/adapters/invoice"
import { getPriceSectionPromises } from "@/lib/counter/adapters/prices"

const item = { id: "ci_fries", name: "french fries", recipeUnit: "lb", skuMatches: [] }
const fries = (price: number, quantity: number) => ({
  id: "l1", lineNumber: 1, sku: "7441436", productName: "POTATO FRY 1/4", quantity, unit: "CS",
  packSize: 1, unitSize: 10, unitSizeUom: "LB", unitPrice: price, extendedPrice: price * quantity,
})
const bill = (id: string, iso: string, price: number, quantity = 6) => ({
  ...fries(price, quantity),
  canonicalIngredientId: item.id,
  invoice: { id, invoiceNumber: `n-${id}`, invoiceDate: new Date(`${iso}T00:00:00.000Z`), vendorName: "Sysco", status: "MATCHED", reviewReasons: null },
})
const usual = [bill("a", "2026-12-03", 20), bill("b", "2026-12-08", 20), bill("c", "2026-12-14", 20), bill("d", "2026-12-18", 20), bill("e", "2026-12-23", 20)]
const high = bill("high", "2026-12-21", 40)

const open = (status = "MATCHED") => {
  db.invoice.findFirst.mockResolvedValue({
    id: "high", invoiceNumber: "n-high", vendorName: "Sysco", invoiceDate: new Date("2026-12-21T00:00:00.000Z"), dueDate: null, status,
    totalAmount: 240, subtotal: 240, taxAmount: 0, isReturn: false, reviewReasons: null, matchConfidence: 1, emailSubject: null,
    emailReceivedAt: null, attachmentName: null, pdfBlobPathname: null, rawExtractionJson: null, store: null,
    lineItems: [{ ...fries(40, 6), matchSource: "sku", canonicalIngredient: item }],
  })
  return getInvoiceSectionPromises({ invoiceId: "high", accountId: "acc" })
}

beforeEach(() => {
  db.canonicalIngredient.findMany.mockReset().mockResolvedValue([{ ...item, _count: { recipeIngredients: 1 } }])
  // Newest first, as the loader asks for them.
  db.invoiceLineItem.findMany.mockReset().mockResolvedValue([...usual, high].sort((a, b) => +b.invoice.invoiceDate - +a.invoice.invoiceDate))
})

it("says it on the bill: the usual price in the bill's own unit, and the dollars", async () => {
  const s = open()
  const reasons = await s.reasons
  if (reasons.status !== "ready") throw new Error(reasons.status)
  const check = reasons.data.checks.find((c) => c.key.startsWith("high:"))!
  expect(check.tone).toBe("warn")
  expect(check.body).toBe("$40.00 a case, usually $20.00 from Sysco. That is $120 more on this bill. Later bills were back to normal, so it is worth asking them why.")
  const lines = await s.lines
  if (lines.status !== "ready") throw new Error(lines.status)
  expect(lines.data.rows[0].cells.priceNote).toBe("Higher than your other bills: usually $20.00 a case")
  expect(db.invoiceLineItem.findMany.mock.calls[0][0].where).toMatchObject({ canonicalIngredientId: { in: ["ci_fries"] }, invoice: { accountId: "acc" } })
})

it("asks nothing of a bill that is still waiting for a decision, and keeps the page when the comparison fails", async () => {
  await open("REVIEW").reasons
  expect(db.invoiceLineItem.findMany).not.toHaveBeenCalled()
  db.invoiceLineItem.findMany.mockRejectedValue(new Error("down"))
  const reasons = await open().reasons
  expect(reasons.status).toBe("ready")
})

it("lists it on Prices with the bill to ask about", async () => {
  const asks = await getPriceSectionPromises("acc").asks
  if (asks.status !== "ready") throw new Error(asks.status)
  expect(asks.data.rows).toHaveLength(1)
  expect(asks.data.rows[0]).toMatchObject({ href: "/dashboard/invoices/high", where: "Sysco, Dec 21, bill n-high", extra: "$120" })
  expect(asks.data.total).toBe("$120")
})

it("lists the stores that pay more for one item, with a bill from each to send (#571)", async () => {
  const at = (id: string, iso: string, price: number, storeId: string) => { const b = bill(id, iso, price); return { ...b, invoice: { ...b.invoice, storeId } } }
  db.invoiceLineItem.findMany.mockResolvedValue([
    at("g2", "2026-12-22", 25, "gl"), at("h2", "2026-12-21", 20, "hw"), at("v2", "2026-12-21", 24, "vn"),
    at("g1", "2026-12-12", 25, "gl"), at("h1", "2026-12-11", 20, "hw"), at("v1", "2026-12-10", 24, "vn"),
  ])
  const asks = await getPriceSectionPromises("acc").asks
  if (asks.status !== "ready") throw new Error(asks.status)
  expect(asks.data.rows).toEqual([])
  expect(asks.data.stores.map((r) => [r.store, r.href, r.extra])).toEqual([
    ["Glendale", "/dashboard/invoices/g2", "$60"], ["Van Nuys", "/dashboard/invoices/v2", "$48"], ["Hollywood", "/dashboard/invoices/h2", null],
  ])
  expect(new Set(asks.data.stores.map((r) => r.group))).toEqual(new Set(["Fries: Glendale and Van Nuys pay more than Hollywood"]))
  expect(asks.data.stores[0]).toMatchObject({ where: "Sysco, Dec 22, bill n-g2", pct: "▲ 25%" })
})
