import { buildSpan, type BillLine, type CountMark, type ItemInfo } from "@/lib/counter/bought-vs-sold"
import type { BvsView } from "@/lib/counter/adapters/bought-vs-sold"

/**
 * A Summary view for the page tests, built by the real arithmetic so the
 * page is never handed a shape the module could not produce. Two stores:
 * Hollywood has invoices for everything, Glendale only for beef.
 */
export const HW = "s_hw"
export const GL = "s_gl"

const NAMES = ["Ground beef", "Potato rolls", "Fries", "House sauce", "Lettuce", "Tomatoes", "Onions", "Butter", "Soft serve mix", "Patty paper"]
export const ITEMS: ItemInfo[] = NAMES.map((name, i) => ({
  ingredientId: `i${i}`, rawName: name.toLowerCase(), name, unit: "each", cost: name === "Butter" ? null : 1,
  layers: [{ label: "Cases", qty: 10, of: "each", per: 10 }],
}))

const FROM = new Date("2026-11-23T12:00:00Z")
const TO = new Date("2026-11-30T12:00:00Z")
const NOW = new Date("2026-12-02T20:00:00Z")

export function summaryView(input: {
  /** 4 is the page's default view; 1 is a single week. */
  weeks: 1 | 4
  /** Hollywood has an inventory at the start and end of the week. */
  inventories?: boolean
  /** The week on screen is the one in progress, with Hollywood's inventory in. */
  thisWeek?: boolean
  /** A bill waiting to be checked at Hollywood, and a rejected one. */
  unchecked?: boolean
}): BvsView {
  const bill = (storeId: string, i: number, qty: number, extra: Partial<BillLine> = {}): BillLine => ({
    invoiceId: `inv_${storeId}_${i}`, storeId, ingredientId: `i${i}`, day: "2026-11-24", qty, spend: qty, status: "counted", label: "Sysco, 24 Nov", ...extra,
  })
  const four = input.weeks === 4
  // Over four weeks a bill a week, as deliveries come; one week's bills land on its Tuesday.
  // Hollywood's onions have one invoice in the four weeks, so the list marks them "invoices missing".
  const weekly = (storeId: string, i: number, qty: number): BillLine[] =>
    four && !(storeId === HW && i === 6)
      ? ["2026-11-03", "2026-11-10", "2026-11-17", "2026-11-24"].map((day, k) => bill(storeId, i, qty / 4, { invoiceId: `inv_${storeId}_${i}_${k}`, day }))
      : [bill(storeId, i, qty)]
  const bills: BillLine[] = [
    ...ITEMS.flatMap((_, i) => weekly(HW, i, 100 + i * 10)),
    ...weekly(GL, 0, 50),
    ...(input.unchecked
      ? [
          bill(HW, 0, 480, { invoiceId: "waiting", status: "waiting", spend: 852 }),
          bill(HW, 0, 480, { invoiceId: "dup", status: "rejected", spend: 1787, label: "Premier Meat Company, 19 Nov" }),
        ]
      : []),
  ]
  const line = (qty: number) => new Map(ITEMS.map((i) => [i.ingredientId, { qty, whole: true }]))
  const counts: CountMark[] = input.inventories
    ? [
        { id: "c0", storeId: HW, at: new Date("2026-11-23T08:30:00Z"), by: "Chris", lines: line(40) },
        { id: "c1", storeId: HW, at: new Date("2026-11-30T08:10:00Z"), by: "Maria", lines: line(30) },
      ]
    : []
  const span = buildSpan({
    items: ITEMS, stores: [{ id: GL, name: "Glendale" }, { id: HW, name: "Hollywood" }],
    from: four ? new Date("2026-11-02T12:00:00Z") : FROM, to: TO,
    before: four ? new Date("2026-10-26T11:00:00Z") : new Date("2026-11-16T12:00:00Z"),
    last: FROM, weeks: input.weeks, now: NOW, counts, bills,
    weekStarts: four ? [new Date("2026-11-02T12:00:00Z"), new Date("2026-11-09T12:00:00Z"), new Date("2026-11-16T12:00:00Z"), FROM, TO] : undefined,
    hasRecipe: new Set(ITEMS.slice(0, 9).map((i) => i.ingredientId)),
    use: () => new Map(ITEMS.map((it) => [it.ingredientId, 60])),
  })
  return {
    weeks: [
      { key: "2026-11-30", label: "This week", inProgress: true },
      { key: "2026-11-23", label: "23–29 Nov", inProgress: false },
      { key: "4w", label: "Last 4 weeks", inProgress: false },
    ],
    week: input.thisWeek ? "2026-11-30" : four ? "4w" : "2026-11-23",
    label: input.thisWeek ? "30 Nov – 6 Dec, so far" : four ? "2–29 Nov" : "23–29 Nov",
    inProgress: Boolean(input.thisWeek),
    company: span.company,
    stores: span.stores,
    thisWeek: [{ id: GL, name: "Glendale", count: null }, { id: HW, name: "Hollywood", count: { id: "c9", at: "2026-12-01T07:10:00.000Z", by: "Maria" } }],
    before: null,
    halalUses: [{ storeId: HW, name: "Hollywood", uses: 34 }, { storeId: GL, name: "Glendale", uses: 16 }],
    unlinkedItems: 3,
    unlinkedAddOns: 39,
    canceledItems: 83,
    gaps: [
      { storeId: GL, kind: "bills", store: "Glendale", items: ["Potato rolls", "Fries", "House sauce", "Lettuce", "Tomatoes", "Onions"], text: "Glendale is missing invoices for 6 items." },
      { storeId: HW, kind: "sizes", store: "Hollywood", items: ["Lettuce"], text: "Hollywood: some boxes have no size yet on 1 item." },
    ],
  }
}
