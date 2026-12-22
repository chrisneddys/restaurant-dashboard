import { describe, expect, it } from "vitest"
import { countReasons, matchOrder, orderNumbersFor, reasonsOf, reviewsSentence, type OrderCandidate } from "@/lib/ratings/review-plain"

const at = (iso: string) => new Date(iso)
const order = (id: string, number: string, when: string, o: Partial<OrderCandidate> = {}): OrderCandidate => ({ id, storeId: "s", platform: "ubereats", number, at: at(when), ...o })
const review = { storeId: "s", platform: "ubereats", externalOrderId: "0c1f-aa-77d2121", at: at("2026-12-20T20:00:00Z") }

describe("a review's order", () => {
  it("knows how each app prints its number", () => {
    expect(orderNumbersFor(review)).toEqual(["D2121"])
    expect(orderNumbersFor({ platform: "doordash", externalOrderId: "ab12CD34" })).toEqual(["AB12CD34", "ab12cd34"])
    expect(orderNumbersFor({ platform: "ubereats", externalOrderId: null })).toEqual([])
  })

  it("takes the newest one before the review, at the same store and app", () => {
    const found = matchOrder(review, [
      order("old", "D2121", "2026-12-01T12:00:00Z"),
      order("right", "D2121", "2026-12-19T12:00:00Z"),
      order("after", "D2121", "2026-12-21T12:00:00Z"),
      order("store", "D2121", "2026-12-20T12:00:00Z", { storeId: "other" }),
    ])
    expect(found?.id).toBe("right")
  })

  it("does not reach back to a reused number", () => {
    expect(matchOrder(review, [order("reused", "D2121", "2026-09-01T12:00:00Z")])).toBeNull()
  })
})

describe("what went wrong", () => {
  it("reads it only from words the guest wrote", () => {
    expect(reasonsOf(null)).toEqual([])
    expect(reasonsOf("Fries were cold and one slider was missing")).toEqual(["missing", "food"])
    expect(reasonsOf("Great burger")).toEqual([])
    expect(countReasons(["cold", "cold and late", null]).map((r) => [r.key, r.value])).toEqual([["food", 2], ["late", 1]])
  })

  it("says how many of the low ones give a reason", () => {
    const top = countReasons(["missing", "missing"])[0]
    expect(reviewsSentence({ all: 40, low: 4, withWords: 2, top, days: 30 })).toBe("4 of 40 reviews were one or two stars. 2 of those say why, and 2 name something missing.")
    expect(reviewsSentence({ all: 0, low: 0, withWords: 0, top: null, days: 30 })).toBe("No reviews came in over the last 30 days.")
  })
})
