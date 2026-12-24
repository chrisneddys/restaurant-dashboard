import { describe, expect, it } from "vitest"
import { checkNeeds, checksWords, daySentence, invoiceNeeds, punchNeeds, salesChange, type DayCheck } from "@/lib/counter/store-day-plain"
import { MISSED_CLOCK_OUT_CODES } from "@/lib/counter/time-records"

const [OUT] = MISSED_CLOCK_OUT_CODES
const check = (o: Partial<DayCheck>): DayCheck => ({ storeId: "s", kind: "EVENING", day: "2026-12-20", status: "partial", done: 9, total: 10, sent: true, missed: [{ item: "Mop", itemId: "i1" }], ...o })

describe("one store's day", () => {
  it("opens the task when a few were missed, the check when many were", () => {
    expect(checkNeeds([check({})])[0].href).toBe("/dashboard/checks/task?store=s&kind=EVENING&item=i1&day=2026-12-20")
    const many = checkNeeds([check({ missed: ["a", "b", "c", "d"].map((item) => ({ item, itemId: null })) })])
    expect(many).toHaveLength(1)
    expect(many[0].href).toBe("/dashboard/checks/history?store=s&day=2026-12-20&kind=EVENING")
  })

  it("leaves days the store was closed out of the count", () => {
    expect(checksWords([check({ status: "closed" })])).toBeNull()
    expect(checkNeeds([check({ status: "closed" })])).toEqual([])
    expect(checksWords([check({ kind: "MORNING", status: "on_time", missed: [] }), check({})])).toEqual({ done: 1, of: 2, words: "Morning done, night missed 1 task" })
  })

  it("lists a person once, and not for a clock-in that only came late", () => {
    const p = (id: string, userId: number, code: string) => ({ id, userId, code, storeId: "s", store: "S", day: "d", lateMin: null })
    const rows = punchNeeds([p("1", 7, OUT), p("2", 7, OUT), p("3", 8, "LATE_CLOCK_IN")], new Map([[7, "Danny Kim"]]))
    expect(rows.map((r) => [r.title, r.href])).toEqual([["Danny Kim has no clock-out", "/dashboard/labor/people/harri-7"]])
  })

  it("opens the exact invoice, and only for one in review", () => {
    const i = { vendor: "Sysco", number: "1", total: 5, day: "2026-12-20", reasons: ["line_math"] }
    expect(invoiceNeeds([{ ...i, id: "a", review: true }, { ...i, id: "b", review: false }]).map((r) => r.href)).toEqual(["/dashboard/invoices/a"])
  })

  it("says a loss is a loss and a missing cost is a limit", () => {
    const a = { store: "Hollywood", sales: "$3,664", kept: "$1,020", lost: false, atMost: true, open: null }
    expect(daySentence(a)).toBe("Hollywood sold $3,664 and kept at most $1,020.")
    expect(daySentence({ ...a, lost: true })).toBe("Hollywood sold $3,664 and lost at least $1,020.")
    expect(daySentence({ ...a, sales: null })).toBe("Hollywood has no sales on file for this day.")
  })

  it("has nothing to compare with a day that sold nothing", () => {
    expect(salesChange(10, 0)).toBeNull()
    expect(salesChange(110, 100)?.tone).toBe("up")
  })
})
