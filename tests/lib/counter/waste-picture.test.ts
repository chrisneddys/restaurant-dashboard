// "Thrown out", added up: the Waste tab's headline, its bars and the
// Inventory overview's tile are all `summarizeWaste`. The rule under test is
// that an entry with no price is listed and counted, never added in as $0.

import { describe, it, expect } from "vitest"
import { matchesWasteSearch, summarizeWaste } from "@/lib/counter/waste-picture"

describe("summarizeWaste", () => {
  it("adds the priced entries and says how many that is", () => {
    const s = summarizeWaste([
      { reason: "EXPIRY", dollars: 10 },
      { reason: "EXPIRY", dollars: null },
      { reason: "DROPPED", dollars: 4.5 },
    ])
    expect(s).toMatchObject({ entries: 3, valued: 2, unpriced: 1, dollars: 14.5 })
  })

  it("is an unknown, not $0, when no entry has a price", () => {
    const s = summarizeWaste([{ reason: "EXPIRY", dollars: null }, { reason: "BURNT", dollars: null }])
    expect(s.dollars).toBeNull()
    expect(s).toMatchObject({ entries: 2, valued: 0, unpriced: 2 })
    expect(s.reasons.every((r) => r.dollars === null)).toBe(true)
  })

  it("is an unknown with nothing logged, and a real $0 for a priced entry worth nothing", () => {
    expect(summarizeWaste([]).dollars).toBeNull()
    expect(summarizeWaste([{ reason: "DROPPED", dollars: 0 }]).dollars).toBe(0)
  })

  it("gives one bar per reason, biggest first, with a reason nobody can value last", () => {
    const s = summarizeWaste([
      { reason: "REMAKE", dollars: 2 },
      { reason: "BURNT", dollars: null },
      { reason: "EXPIRY", dollars: 9 },
      { reason: "EXPIRY", dollars: null },
      { reason: "DROPPED", dollars: 5 },
    ])
    expect(s.reasons.map((r) => [r.label, r.entries, r.unpriced, r.dollars])).toEqual([
      ["Went bad", 2, 1, 9],
      ["Dropped", 1, 0, 5],
      ["Remake", 1, 0, 2],
      ["Burnt", 1, 1, null],
    ])
    // The bars add up to the headline.
    expect(s.reasons.reduce((t, r) => t + (r.dollars ?? 0), 0)).toBe(s.dollars)
  })
})

describe("matchesWasteSearch", () => {
  const halal = { name: "Halal ground beef", rawName: "ground beef 73/27 halal creekstone" }
  it("finds halal beef by its plain name and by the invoice name", () => {
    expect(matchesWasteSearch(halal, "halal")).toBe(true)
    expect(matchesWasteSearch(halal, "Creekstone")).toBe(true)
    expect(matchesWasteSearch(halal, "73/27")).toBe(true)
  })
  it("does not find an item the search does not name, and finds all on an empty search", () => {
    expect(matchesWasteSearch(halal, "tomato")).toBe(false)
    expect(matchesWasteSearch({ name: "Tomato" }, "creekstone")).toBe(false)
    expect(matchesWasteSearch(halal, "  ")).toBe(true)
  })
})
