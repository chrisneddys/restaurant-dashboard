import { describe, expect, it } from "vitest"
import { hasStoppedSelling } from "@/lib/counter/stopped-selling"

const N = 45
const store = Array(N).fill(400)
/** Sold `usual` a day until `ago` finished days ago, then `after`. */
const pausedFor = (ago: number, usual = 120, after = 0) => Array.from({ length: N }, (_, i) => (i < N - ago ? usual + (i % 5) * 6 : after))

describe("hasStoppedSelling", () => {
  it("knows an item the store paused, however long ago, stray orders and all", () => {
    for (const ago of [3, 5, 12, 29]) expect(hasStoppedSelling(pausedFor(ago), store)).toBe(true)
    expect(hasStoppedSelling(pausedFor(6, 120, 4), store)).toBe(true)
    expect(hasStoppedSelling(pausedFor(27, 120, 5), store)).toBe(true)
  })
  it("keeps an item that still sells, or has only been quiet two days", () => {
    expect(hasStoppedSelling(pausedFor(0), store)).toBe(false)
    expect(hasStoppedSelling(pausedFor(2), store)).toBe(false)
    expect(hasStoppedSelling(pausedFor(10, 120, 60), store)).toBe(false)
  })
  it("does not take a slow seller's quiet days for a pause", () => {
    expect(hasStoppedSelling(Array.from({ length: N }, (_, i) => (i % 5 === 0 ? 2 : 0)), store)).toBe(false)
  })
  it("does not read closed days or missing orders as a pause", () => {
    const shut = store.map((v, i) => (i >= N - 6 ? 0 : v))
    expect(hasStoppedSelling(pausedFor(6), shut)).toBe(false)
    const partly = store.map((v, i) => (i >= N - 6 ? 40 : v))
    expect(hasStoppedSelling(pausedFor(6), partly)).toBe(false)
  })
  it("says nothing about an item no recipe reaches, or a store with no orders", () => {
    expect(hasStoppedSelling(Array(N).fill(0), store)).toBe(false)
    expect(hasStoppedSelling(pausedFor(6), Array(N).fill(0))).toBe(false)
  })
})
