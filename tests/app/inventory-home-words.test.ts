// The Inventory heads' words: $0 is not "no price yet", and a store's status
// word follows missing, then over-ordered, then nothing worked out.

import { describe, expect, it } from "vitest"
import { missingDollars, weekStatus } from "@/app/dashboard/(counter)/count/home-words"
import type { Tally } from "@/lib/counter/inventory-plain"

const tally = (t: Partial<Tally>): Tally => ({ missing: 0, over: 0, ok: 0, cant: 0, missingALotDollars: null, allMissingDollars: null, ...t })

describe("missingDollars", () => {
  it("is the tally's own figure when a priced item went missing", () => {
    expect(missingDollars(tally({ missing: 1, ok: 3, allMissingDollars: 40, missingALotDollars: 40 }))).toBe(40)
  })
  it("is $0, not unknown, for a week where everything worked out and nothing is missing a lot", () => {
    expect(missingDollars(tally({ ok: 12, over: 3 }))).toBe(0)
  })
  it("stays unknown when items are missing a lot and none has a price", () => {
    expect(missingDollars(tally({ missing: 2, ok: 5 }))).toBeNull()
  })
  it("stays unknown when nothing could be worked out", () => {
    expect(missingDollars(tally({ cant: 7 }))).toBeNull()
  })
})

describe("weekStatus", () => {
  it("missing a lot wins", () => {
    expect(weekStatus(tally({ missing: 2, over: 5, ok: 1 }))).toEqual({ tone: "bad", label: "2 missing a lot" })
  })
  it("over-ordered is a warning, not Adds up", () => {
    expect(weekStatus(tally({ over: 5, ok: 9 }))).toEqual({ tone: "warn", label: "5 over-ordered" })
  })
  it("a week of only can't-tell items does not add up", () => {
    expect(weekStatus(tally({ cant: 4 }))).toEqual({ tone: "wait", label: "Can't tell yet" })
  })
  it("adds up otherwise", () => {
    expect(weekStatus(tally({ ok: 9, cant: 1 }))).toEqual({ tone: "good", label: "Adds up" })
  })
})
