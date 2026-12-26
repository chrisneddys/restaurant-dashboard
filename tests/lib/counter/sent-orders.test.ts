// Orders marked as sent: which bill answers which order, and what it has different.
import { describe, expect, it } from "vitest"
import { onTheWay, oneLineEach, sentViews, type SentBill, type SentOrder } from "@/lib/counter/sent-orders"

const cs = { one: "case", noun: "cases" }
const order = (over: Partial<SentOrder> = {}): SentOrder => ({
  id: "o1", storeId: "s1", vendor: "Sysco", day: "2026-12-07", leadDays: 2, leadSet: true,
  lines: [{ id: "cups", name: "20 oz cups", qty: 2, buy: cs, per: 720 }, { id: "fries", name: "Fries", qty: 3, buy: cs, per: 27 }],
  at: Date.parse(`${over.day ?? "2026-12-07"}T18:00:00Z`),
  ...over,
})
const bill = (day: string, got: Record<string, number | null>, over: Partial<SentBill> = {}): SentBill => ({
  id: `b-${day}`, storeId: "s1", vendor: "Sysco", day, got: new Map(Object.entries(got).map(([id, qty]) => [id, { name: id, qty }])), at: Date.parse(`${day}T22:00:00Z`), unlinked: 0, ...over,
})
const one = (bills: SentBill[], today = "2026-12-09", o = order()) => sentViews([o], bills, today)[0]!

describe("sentViews", () => {
  it("is on the way until the bill comes, late three days past the vendor's time", () => {
    expect(one([], "2026-12-12").state).toBe("way")
    expect(one([], "2026-12-13").state).toBe("late")
    expect(one([bill("2026-12-09", { cups: 1440, fries: 81 })])).toMatchObject({ state: "billed", differs: [] })
  })

  it("says what is missing, short and extra, and takes a case billed by weight", () => {
    expect(one([bill("2026-12-09", { cups: 720, soap: 1 })]).differs).toEqual([
      "Not on the bill: Fries.",
      "20 oz cups: ordered 2 cases, the bill has 1.",
      "On the bill, not on your order: soap.",
    ])
    expect(one([bill("2026-12-09", { cups: 1400, fries: 84 })]).differs).toEqual([])
    expect(one([bill("2026-12-09", { cups: null, fries: 81 })]).differs).toEqual(["Can't compare the amount: 20 oz cups."])
  })

  it("points at lines not linked yet before calling an item missing", () => {
    expect(one([bill("2026-12-09", { cups: 1440 }, { unlinked: 1 })]).differs).toEqual([
      "Not on the bill: Fries. But 1 line on it is not linked to an item yet, so check the bill.",
    ])
  })

  it("never takes another store's, vendor's or earlier bill, nor a same-day bill for something else", () => {
    const full = { cups: 1440, fries: 81 }
    for (const b of [bill("2026-12-09", full, { storeId: "s2" }), bill("2026-12-09", full, { vendor: "KEVIDKO" }), bill("2026-12-06", full), bill("2026-12-22", full), bill("2026-12-09", { soap: 1 })])
      expect(one([b]).state).toBe("way")
    const three = order({ lines: ["a", "b", "c"].map((id) => ({ id, name: id, qty: 1, buy: cs, per: 1 })) })
    expect(one([bill("2026-12-07", { a: 1 })], "2026-12-08", three).state).toBe("way")
    expect(one([bill("2026-12-07", { a: 1, b: 1 })], "2026-12-08", three).state).toBe("billed")
    // Today's delivery, billed this morning, is the order before.
    expect(one([bill("2026-12-07", { a: 1, b: 1 }, { at: Date.parse("2026-12-07T14:00:00Z") })], "2026-12-08", three).state).toBe("way")
  })

  it("gives the bill to the reorder when the first order was already late", () => {
    const v = sentViews([order({ day: "2026-12-01" }), order({ id: "again", day: "2026-12-08" })], [bill("2026-12-10", { cups: 1440, fries: 81 })], "2026-12-10")
    expect(v.map((x) => [x.id, x.state])).toEqual([["again", "billed"], ["o1", "late"]])
  })

  it("adds up an item that is on the order twice after a merge", () => {
    const l = { id: "a", name: "A", buy: cs }
    expect(oneLineEach([{ ...l, qty: 2, per: 10 }, { ...l, qty: 4, per: 5 }])).toEqual([{ ...l, qty: 4, per: 10 }])
  })

  it("gives one bill to one order, the oldest, and adds up bills of the same day", () => {
    const two = [order(), order({ id: "o2", day: "2026-12-08" })]
    const v = sentViews(two, [bill("2026-12-09", { cups: 1440, fries: 81 })], "2026-12-09")
    expect(v.map((x) => [x.id, x.state])).toEqual([["o2", "way"], ["o1", "billed"]])
    expect(one([bill("2026-12-09", { cups: 720 }), bill("2026-12-09", { cups: 720, fries: 81 }, { id: "b2" })]).differs).toEqual([])
  })
})

it("only an order still on the way keeps its items off the list", () => {
  const views = sentViews([order(), order({ id: "old", day: "2026-11-20", lines: [{ id: "oil", name: "Oil", qty: 1, buy: cs, per: 35 }] })], [], "2026-12-08")
  expect([...(onTheWay(views).get("s1")?.keys() ?? [])]).toEqual(["cups", "fries"])
})
