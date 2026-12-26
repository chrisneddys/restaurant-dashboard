// To order's page: every store at once must give each store exactly what its own To order tab gave, and say it in true words.
import { describe, expect, it, vi } from "vitest"

vi.mock("@/lib/prisma", () => ({ prisma: {} }))

import { orderPageOf } from "@/lib/counter/adapters/order-page"
import type { LatestBoard } from "@/lib/counter/adapters/inventory-plain"
import { runningLow, type OrderBoard } from "@/lib/counter/inventory-home"
import { arriveIn, billedSay, dueOf, moneySay, orderMoney, orderText, runOutSay, sendSay, sentState, sentSteps, shelfDays, startQty, toSendSay, whySay } from "@/lib/counter/order-page"
import { onTheWay, sentViews, type SentView } from "@/lib/counter/sent-orders"
import * as hx from "../../app/fixtures/inventory-home"

const over = (storeId: string, ...ids: string[]) => ({ store: { id: storeId, name: storeId, accent: "" }, last: { doneAt: "2026-12-07T17:41:00Z" }, week: { rows: ids.map((id) => ({ id, name: id === "i_fries" ? "Fries" : id, rawName: id, hasPhoto: true, unit: { one: "box", noun: "boxes" }, figs: { tag: "over", left: 12 } })) } })
const latestOf = (...stores: ReturnType<typeof over>[]) => ({ stores, list: 29 }) as unknown as LatestBoard
const cs = { one: "case", noun: "cases" }
const way = (storeId: string, vendor: string, ids: string[]): SentView[] =>
  sentViews([{ id: `${storeId}-1`, storeId, vendor, day: "2026-12-06", at: 1, leadDays: 3, leadSet: false, lines: ids.map((id) => ({ id, name: id, qty: 1, buy: cs, per: 1 })) }], [], "2026-12-07")
const page = (board: OrderBoard = hx.orderBoard(), latest: LatestBoard | null = null, sent: SentView[] = []) =>
  orderPageOf({ board, latest, sent, offLists: { [hx.orderBoard().stores[1].id]: ["Forks"] }, supplies: [] })

/** What the To order tab on one store's screen did (`openOrder` and `leaveOff`), kept here word for word as the figure to match. */
function oldTab(board: OrderBoard, storeId: string, latest: LatestBoard | null, allSent: SentView[]) {
  const store = board.stores.find((s) => s.id === storeId)!
  const low = new Set(store.vendors.flatMap((v) => v.rows.filter(runningLow).map((r) => r.id)))
  const tagged = (latest?.stores.find((s) => s.store.id === storeId)?.week?.rows ?? []).filter((r) => r.figs.tag === "over" && !low.has(r.id))
  const sent = onTheWay(allSent.filter((s) => s.storeId === storeId)).get(storeId) ?? new Map<string, unknown>()
  const off = new Set([...tagged.map((r) => r.id), ...sent.keys()])
  return store.vendors
    .map((v) => ({ vendor: v.vendor, rows: v.rows.filter((r) => !off.has(r.id)).map((r) => [r.id, r.cases ?? Math.ceil(r.orderQty), r.buy.noun, r.eachDollars]) }))
    .filter((v) => v.rows.length > 0)
}
const byVendor = (a: { vendor: string }, b: { vendor: string }) => a.vendor.localeCompare(b.vendor)

describe("every store in one page", () => {
  const HW = hx.orderBoard().stores[1].id
  it.each([
    ["nothing left off", null, []],
    ["over-ordered items left off, but not one running low", latestOf(over(HW, "i_fries", "i_cups", "i_water")), []],
    ["items on the way left off", null, way(HW, "Sysco", ["i_cups", "i_oil"])],
    ["both", latestOf(over(HW, "i_fries")), way(HW, "Sysco", ["i_cups"])],
  ] as Array<[string, LatestBoard | null, SentView[]]>)("gives each store the amounts its own tab gave: %s", (_n, latest, sent) => {
    const board = hx.orderBoard()
    const p = page(board, latest, sent)
    for (const s of board.stores) {
      const now = p.orders.filter((o) => o.storeId === s.id).map((o) => ({ vendor: o.vendor ?? "No invoice at this store yet", rows: o.lines.map((l) => [l.id, startQty(l), l.buy.noun, l.eachDollars]) }))
      expect(now.sort(byVendor)).toEqual(oldTab(board, s.id, latest, sent).sort(byVendor))
    }
  })

  it("says what each store leaves off, and why a list is not to be trusted", () => {
    const p = page(hx.orderBoard(), latestOf(over(HW, "i_fries", "i_oil")), way(HW, "Sysco", ["i_cups", "i_oil"]))
    const hw = p.stores.find((s) => s.store.id === HW)!
    expect([hw.over, hw.onWay, hw.offList, hw.doubt]).toEqual([["Fries"], ["20 oz cups", "Fry oil"], ["Forks"], null])
    expect(p.stores[0]).toMatchObject({ open: true, doubt: expect.stringContaining("7 of 29 items") })
  })

  it("puts what has to go today first, the biggest order on top", () => {
    const p = page()
    expect(p.orders.map((o) => [o.storeId.slice(2), o.vendor, dueOf(o)])).toEqual([["hw", "Sysco", 0], ["vn", null, 0], ["hw", "Individual FoodService", 2]])
  })

  it("gives crew's ask the last inventory of that item at that store only", () => {
    const row = { alertId: "a", storeId: HW, store: "Hollywood", ingredientId: "i_fries", name: "Fries", rawName: "fries", hasPhoto: false, level: "low" as const, by: "", quote: "", when: "" }
    const p = orderPageOf({ board: hx.orderBoard(), latest: latestOf(over(HW, "i_fries")), sent: [], offLists: {}, supplies: [row, { ...row, alertId: "b", storeId: "s_vn" }, { ...row, alertId: "c", ingredientId: null }] })
    expect(p.asked.map((a) => a.last)).toEqual([{ left: "12 boxes", day: "Mon Dec 7" }, null, null])
  })
})

describe("the words", () => {
  const today = "2026-12-07"
  const sysco = { ...page().orders[0], leadDays: 2, leadSet: true }
  const [cups] = sysco.lines

  it("names a day it comes only when the vendor's days are known", () => {
    expect(sendSay(sysco, today)).toBe("Send today and it should come Wed Dec 9")
    expect(sendSay({ ...sysco, sendIn: 1 }, today)).toBe("Send tomorrow and it should come Thu Dec 10")
    expect(sendSay({ ...sysco, sendIn: 3 }, today)).toBe("Send by Thu Dec 10 and it should come Sat Dec 12")
    expect(sendSay({ ...sysco, leadSet: false }, today)).toBe("Send today")
    expect(arriveIn({ ...sysco, leadSet: false })).toBeNull()
  })

  it("draws the shelf from the draft's days left, and nothing when they can't be read", () => {
    const l = { ...cups, daysLeft: 2.5, spare: 1 }
    const s = shelfDays(l, sysco, today)!
    expect(s.days.map((d) => d.letter).join("")).toBe("MTWTFSS")
    expect(s.days.map((d) => d.full)).toEqual([1, 1, 0.5, 0, 0, 0, 0])
    expect(s.days.findIndex((d) => d.arrives)).toBe(2)
    expect(s.tone).toBe("warn")
    expect(shelfDays({ ...l, daysLeft: 1.5 }, sysco, today)!.tone).toBe("bad")
    // Today's sales are in, so the days left start tomorrow.
    expect(shelfDays({ ...l, startDay: "2026-12-08" }, sysco, today)!.days.map((d) => d.full)).toEqual([1, 1, 1, 0.5, 0, 0, 0])
    expect(shelfDays({ ...l, daysLeft: null }, sysco, today)).toBeNull()
  })

  it("says when it runs out", () => {
    const at = (daysLeft: number | null, more = {}) => runOutSay({ ...cups, daysLeft, ...more }, today)
    expect([at(0.4), at(1.2), at(2.5), at(9.3), at(null), at(0, { out: true })]).toEqual(["Runs out today", "Runs out tomorrow", "Runs out Wed", "9 days left", "", "Out now, by the numbers"])
  })

  it("explains an amount with the draft's own numbers", () => {
    const w = whySay({ ...cups, onHand: "40 cups", perDay: "60 cups", spare: 1 }, sysco, "Hollywood")
    expect(w.from).toBe("About 40 cups left, worked out from the inventory done today and what sold since. Hollywood uses about 60 cups a day.")
    expect(w.so).toBe("1 case covers about 7 days: 2 until it comes, 4 after that and 1 to be safe.")
    expect(whySay(cups, { ...sysco, leadSet: false }, "Hollywood").so).toContain("a guess until you type it")
    expect(whySay({ ...cups, out: true }, sysco, "Hollywood").from).toContain("Check the shelf before you order.")
  })

  it("totals only real prices and says when some have none", () => {
    const m = orderMoney(sysco.lines, startQty)
    expect(m).toEqual({ dollars: 28 * 1 + 28 * 6, items: 3, unpriced: 1 })
    expect(moneySay(m)).toBe("3 items, 1 with no price")
    expect(moneySay({ items: 2, unpriced: 2 })).toBe("2 items, none has a price")
    expect(orderMoney(sysco.lines, () => 0)).toEqual({ dollars: null, items: 0, unpriced: 0 })
    const p = page()
    const s = toSendSay(p.orders, p.stores, (_o, l) => startQty(l))
    expect(s).toEqual({ today: 2, say: "orders to send today,", strong: "about $364, and 1 item with no price.", after: "1 more can wait. We can\u2019t be sure about Glendale and Van Nuys yet." })
    expect(toSendSay([], [{ ...p.stores[1] }], () => 0)).toMatchObject({ today: 0, say: "orders to send today.", strong: "You are covered.", after: "" })
    // Nothing drafted for the wrong reason is never "covered".
    expect(toSendSay([], [p.stores[0]], () => 0)).toMatchObject({ strong: "", after: "We can\u2019t be sure about Glendale yet." })
  })

  it("copies the order as plain text without the lines set to nothing", () => {
    expect(orderText("Sysco", "Hollywood", [{ name: "Fries", qty: 1, unit: cs }, { name: "Buns", qty: 0, unit: cs }, { name: "Oil", qty: 40, unit: { one: "lb", noun: "lb" } }])).toBe("Sysco order for Hollywood\n- 1 case Fries\n- 40 lb Oil")
  })
})

describe("a sent order", () => {
  const order = { id: "o", storeId: "s", vendor: "Sysco", day: "2026-12-07", at: Date.parse("2026-12-07T18:00:00Z"), leadDays: 2, leadSet: true, lines: [{ id: "a", name: "Cheese", qty: 5, buy: cs, per: 10 }, { id: "b", name: "Beef", qty: 7, buy: cs, per: 40 }] }
  const bill = (a: number | null, b?: number) => ({ id: "inv", storeId: "s", vendor: "Sysco", day: "2026-12-09", at: Date.parse("2026-12-09T22:00:00Z"), unlinked: 0, got: new Map([["a", { name: "Cheese", qty: a }], ...(b === undefined ? [] : [["b", { name: "Beef", qty: b }] as const])]) })
  const view = (bills: ReturnType<typeof bill>[], today = "2026-12-09", o = order) => {
    const [v] = sentViews([o], bills, today)
    return { ...v, items: v.items.map((i) => ({ ...i, rawName: i.name, hasPhoto: false })) }
  }

  it("goes from sent to billed, with ordered beside billed", () => {
    expect(sentState(view([])).words).toBe("On the way")
    expect(sentState(view([], "2026-12-13")).words).toBe("No bill yet")
    expect(sentSteps(view([])).steps.map((s) => [s.day, s.mark])).toEqual([["Mon Dec 7", "done"], ["Wed Dec 9", null], ["", null], ["", null]])
    expect(sentSteps(view([], "2026-12-09", { ...order, leadSet: false })).steps[1].day).toBe("Day not set")
    const same = view([bill(50, 280)])
    expect([sentState(same).words, same.items.map((i) => [i.qty, i.billed, billedSay(i)])]).toEqual(["Bill matches", [[5, 5, ""], [7, 7, ""]]])
    const off = view([bill(60)])
    expect(sentState(off)).toEqual({ words: "Check the bill", tone: "bad" })
    expect(off.items.map((i) => [i.billed, billedSay(i)])).toEqual([[6, "1 more than you ordered"], [null, "Not on the bill"]])
    expect(sentSteps(off).steps[3]).toMatchObject({ label: "Does not match", mark: "bad" })
    expect(billedSay(view([bill(null, 280)]).items[0])).toBe("Can\u2019t compare the amount")
  })
})
