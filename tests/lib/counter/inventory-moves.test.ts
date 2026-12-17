// Moves between stores made plain: the boxes a move is entered in, how a move
// reads, where a move is put at each store, and "Did this move?".
import { describe, expect, it, vi } from "vitest"

// `movesIn` is pure; its module reaches the database client as it loads.
vi.mock("@/lib/prisma", () => ({ prisma: {} }))
import {
  HINT_EXTRA_SHARE, HINTS_PER_STORE, enteredOf, hintAsk, hintKey, hintTitle, hintsFor, moveHints, moveLayers, moveLine, moveNote, moveSums, moveWords,
  placeMove, planMove, storeStretches,
  type HintWeek, type MoveBoxes,
} from "@/lib/counter/inventory-moves"
import { plainItem, type DisplayUnit, type FlowFacts, type FlowWhy } from "@/lib/counter/inventory-plain"
import type { Layer } from "@/lib/counter/count-layers"
import { movesIn, type MoveRow } from "@/lib/counter/adapters/item-flow"

const BUNS: DisplayUnit = { noun: "buns", one: "bun", per: 1, whole: true }
const HW = { id: "s_hw", name: "Hollywood", accent: "var(--ct-store-2)" }
const GL = { id: "s_gl", name: "Glendale", accent: "var(--ct-store-1)" }
const VN = { id: "s_vn", name: "Van Nuys", accent: "var(--ct-store-3)" }

/** Potato rolls: cases of 72, bags of 12, loose buns. */
const ROLL_LAYERS: Layer[] = [
  { label: "Cases", qty: 6, of: "Bags", per: 72 },
  { label: "Bags", qty: 12, of: "each", per: 12 },
  { label: "Loose (each)", qty: 1, of: "each", per: 1 },
]
const BOXES: MoveBoxes = { countItemId: "ci_rolls", layers: moveLayers(ROLL_LAYERS, BUNS), size: 3 }

describe("the boxes a move is entered in", () => {
  it("are the sized boxes, biggest first, never the loose layer, in the item's unit", () => {
    expect(BOXES.layers).toEqual([
      { index: 0, label: "Cases", per: 72 },
      { index: 1, label: "Bags", per: 12 },
    ])
  })
  it("leave out a box with no size", () => {
    expect(moveLayers([{ label: "Trays", qty: 0, of: "each", per: 0, unsized: true }, ROLL_LAYERS[2]], BUNS)).toEqual([])
  })
  it("are in the item's own unit when it is shown in boxes: a 6-bottle case is 6 bottles", () => {
    const bottles: DisplayUnit = { noun: "bottles", one: "bottle", per: 500, whole: false }
    expect(moveLayers([{ label: "Cases", qty: 6, of: "Bottles", per: 3000 }, { label: "Bottles", qty: 500, of: "ml", per: 500 }], bottles))
      .toEqual([{ index: 0, label: "Cases", per: 6 }, { index: 1, label: "Bottles", per: 1 }])
  })
})

describe("a move as it reads", () => {
  it("shows what was entered, box by box", () => {
    expect(moveWords({ countItemId: "ci", parts: [{ label: "Cases", qty: 5 }] }, 360, BUNS)).toBe("5 cases")
    expect(moveWords({ countItemId: "ci", parts: [{ label: "Cases", qty: 1 }, { label: "Bags", qty: 2 }] }, 96, BUNS)).toBe("1 case + 2 bags")
  })
  it("falls back to the item's unit when what was entered can't be read", () => {
    expect(moveWords(null, 360, BUNS)).toBe("360 buns")
    expect(enteredOf({ countItemId: "ci", parts: [{ label: "Cases", qty: 0 }] })).toBeNull()
  })
  it("says where it went, the day it was put in and by whom", () => {
    // Tue Dec 15, 10 am in Los Angeles.
    const m = { dir: "out" as const, store: GL, words: "5 cases", saidAt: "2026-12-15T18:00:00Z", by: "Chris" }
    expect(moveLine(m)).toBe("5 cases to Glendale · Tue, by Chris")
    expect(moveLine({ ...m, dir: "in", store: HW, by: null })).toBe("5 cases from Hollywood · Tue")
  })
  it("adds up by store for the sum's own lines, came-from first", () => {
    expect(moveSums([
      { dir: "out", store: GL, qty: 288 },
      { dir: "in", store: VN, qty: 24 },
      { dir: "out", store: GL, qty: 72 },
    ])).toEqual([
      { dir: "in", store: VN, qty: 24 },
      { dir: "out", store: GL, qty: 360 },
    ])
  })
  it("rounds to one decimal from the first move, not only once a second is added", () => {
    expect(moveSums([{ dir: "out", store: GL, qty: 2.345 }])).toEqual([{ dir: "out", store: GL, qty: 2.3 }])
    expect(moveSums([{ dir: "out", store: GL, qty: 2.345 }, { dir: "out", store: GL, qty: 1 }])).toEqual([{ dir: "out", store: GL, qty: 3.3 }])
  })
})

describe("the figures, after a move", () => {
  const why: FlowWhy = { start: "entered", end: "entered", bills: "ok", unreadable: [], recipe: "ok", unsizedBox: null }
  const pick = { ok: true as const, unit: BUNS }
  const holly: FlowFacts = { start: 360, cameIn: 1440, end: 250, sold: 1150, trim: 0, logged: 0, short: 400, shortDollars: 200, rough: false }

  it("Missing a lot before; Adds up once the move is in, Had kept as start + bought", () => {
    expect(plainItem(holly, why, pick).tag).toBe("missing")
    const f = plainItem({ ...holly, short: 40, shortDollars: 20, movedOut: 360 }, why, pick)
    expect(f).toMatchObject({ tag: "ok", had: 1800, movedOut: 360, movedIn: 0, missing: 40, dollars: 20 })
  })

  it("at the receiving store, the extra is gone and so is the over-ordered look", () => {
    const glen: FlowFacts = { start: 200, cameIn: 1000, end: 380, sold: 1180, trim: 0, logged: 0, short: 0, shortDollars: 0, rough: false, movedIn: 360 }
    expect(plainItem(glen, why, pick)).toMatchObject({ tag: "ok", had: 1200, movedIn: 360, extra: null, missing: 0 })
  })

  it("a move never makes an unknown figure known", () => {
    const f = plainItem({ ...holly, start: null, short: null, shortDollars: null, movedOut: 360 }, { ...why, start: "missing" }, pick)
    expect(f).toMatchObject({ tag: "cant", had: null, missing: null, dollars: null, movedOut: 360 })
    expect(plainItem({ ...holly, movedOut: 360 }, why, { ok: false, reason: "no unit" })).toMatchObject({ movedOut: null, missing: null })
  })
})

describe("where a move is put at each store", () => {
  const d = (s: string) => new Date(s)
  const week = { from: d("2026-12-07T05:00:00Z"), to: d("2026-12-14T05:00:00Z") }
  const NOW = d("2026-12-17T20:00:00Z")

  it("is inside the sending store's week, where the other store's stretch overlaps it most", () => {
    const other = [
      { from: d("2026-11-30T04:00:00Z"), to: d("2026-12-08T04:00:00Z") },
      { from: d("2026-12-08T04:00:00Z"), to: d("2026-12-15T04:00:00Z") },
    ]
    const { at, lands } = placeMove(week, other)
    expect(lands).toBe(true)
    expect(at.getTime()).toBe(Date.parse("2026-12-11T04:30:00Z"))
    expect(at >= week.from && at < week.to).toBe(true)
    expect(at >= other[1].from && at < other[1].to).toBe(true)
  })

  it("is the middle of the week, and says it does not land, when the other store has nothing beside it", () => {
    expect(placeMove(week, [])).toEqual({ at: d("2026-12-10T17:00:00.000Z"), lands: false })
  })

  // The reviewer's case: Hollywood's week Dec 1 to Dec 8; Glendale finished
  // Nov 24 and Dec 2 and nothing since. The bread is in Glendale's open
  // stretch, not in its closed Nov 24 to Dec 2 week (a fake 360 missing there).
  it("goes in the receiving store's open stretch when that is where the week mostly is", () => {
    const hollywood = [d("2026-11-24T06:00:00Z"), d("2026-12-01T06:00:00Z"), d("2026-12-08T06:00:00Z")]
    const glendale = [d("2026-11-24T05:00:00Z"), d("2026-12-02T05:00:00Z")]
    const placed = planMove({ when: "week", sender: hollywood, end: 2, receiver: glendale, now: NOW })!
    expect(placed.lands).toBe(true)
    // The middle of Dec 2 05:00 to Dec 8 06:00.
    expect(placed.at.toISOString()).toBe("2026-12-05T05:30:00.000Z")
    // Which stretch takes it, at each store, by the same [from, to) slice the figures use.
    const row: MoveRow = { id: "t", fromStoreId: "s_hw", toStoreId: "s_gl", canonicalIngredientId: "rolls", qty: 360, entered: null, occurredAt: placed.at, createdAt: NOW, source: "button", createdByUser: null }
    expect(movesIn([row], "s_hw", hollywood[1], hollywood[2]).get("rolls")?.movedOut).toBe(360)
    expect(movesIn([row], "s_hw", hollywood[0], hollywood[1]).size).toBe(0)
    expect(movesIn([row], "s_gl", glendale[0], glendale[1]).size).toBe(0)
    expect(movesIn([row], "s_gl", glendale[1], NOW).get("rolls")?.movedIn).toBe(360)
  })

  it("the week before is the stretch before the one on screen", () => {
    const hollywood = [d("2026-11-24T06:00:00Z"), d("2026-12-01T06:00:00Z"), d("2026-12-08T06:00:00Z")]
    const glendale = [d("2026-11-24T05:00:00Z"), d("2026-12-02T05:00:00Z")]
    const placed = planMove({ when: "before", sender: hollywood, end: 2, receiver: glendale, now: NOW })!
    expect(placed.at >= hollywood[0] && placed.at < hollywood[1]).toBe(true)
    expect(placed.at >= glendale[0] && placed.at < glendale[1]).toBe(true)
    expect(planMove({ when: "before", sender: hollywood, end: 1, receiver: glendale, now: NOW })).toBeNull()
    expect(planMove({ when: "week", sender: hollywood.slice(0, 1), end: 0, receiver: glendale, now: NOW })).toBeNull()
  })

  it("since the last inventory is now, in both stores' open stretches", () => {
    const placed = planMove({ when: "since", sender: [d("2026-12-14T06:00:00Z")], end: 0, receiver: [d("2026-12-14T05:00:00Z")], now: NOW })
    expect(placed).toEqual({ at: NOW, lands: true })
    expect(planMove({ when: "since", sender: [d("2026-12-14T06:00:00Z")], end: 0, receiver: [], now: NOW })).toEqual({ at: NOW, lands: false })
  })

  it("a receiving store whose first inventory came after the week does not take it in", () => {
    const placed = planMove({ when: "week", sender: [week.from, week.to], end: 1, receiver: [d("2026-12-15T05:00:00Z")], now: NOW })!
    expect(placed).toEqual({ at: d("2026-12-10T17:00:00.000Z"), lands: false })
  })

  it("a stretch is [from, to): a move at the closing inventory's minute belongs to the next stretch", () => {
    const stretches = storeStretches([week.from, week.to], NOW)
    expect(stretches).toEqual([week, { from: week.to, to: NOW }])
    const row: MoveRow = { id: "t", fromStoreId: "s_hw", toStoreId: "s_gl", canonicalIngredientId: "rolls", qty: 72, entered: null, occurredAt: week.to, createdAt: NOW, source: "button", createdByUser: null }
    expect(movesIn([row], "s_hw", week.from, week.to).size).toBe(0)
    expect(movesIn([row], "s_hw", week.to, NOW).get("rolls")?.movedOut).toBe(72)
  })

  it("the note says plainly where it shows", () => {
    const o = { from: "Hollywood", to: "Glendale" }
    expect(moveNote({ ...o, when: "since", lands: true, toHasInventory: true })).toBe(
      "It goes in the next week each store finishes: moved out at Hollywood, came from Hollywood at Glendale. On hand and To order take it in now.",
    )
    expect(moveNote({ ...o, when: "week", lands: true, toHasInventory: true })).toBe(
      "It shows as moved at Hollywood and as came from Hollywood at Glendale, so neither reads it as missing.",
    )
    expect(moveNote({ ...o, when: "since", lands: false, toHasInventory: false })).toBe(
      "It shows as moved at Hollywood. Glendale has no inventory yet, so its first one will find this on the shelf.",
    )
    expect(moveNote({ ...o, when: "week", lands: false, toHasInventory: true })).toBe(
      "It shows as moved at Hollywood. Glendale's first inventory came after that week, so it found this on the shelf.",
    )
  })
})

// ---------------------------------------------------------------------------
// Did this move?
// ---------------------------------------------------------------------------

type Figs = HintWeek["rows"][number]["figs"]
const missingFigs = (missing: number, dollars = missing * 0.5): Figs => ({ tag: "missing", missing, extra: null, dollars })
const extraFigs = (extra: number): Figs => ({ tag: "ok", missing: 0, extra, dollars: null })
const rollRow = (figs: Figs, moves: HintWeek["rows"][number]["moves"] = [], boxes: MoveBoxes | null = BOXES) => ({
  id: "rolls", name: "Potato rolls", rawName: "martins potato roll", hasPhoto: false, unit: BUNS, figs, moves, boxes,
})
const wk = (store: typeof HW, rows: HintWeek["rows"], from = "2026-12-07T05:00:00Z", to = "2026-12-14T05:00:00Z", weekKey = "2026-12-07"): HintWeek => ({
  store, countId: `c_${store.id}_${weekKey}`, from: new Date(from), to: new Date(to), weekKey, rows,
})

describe("Did this move?", () => {
  const owner = () => [wk(HW, [rollRow(missingFigs(400))]), wk(GL, [rollRow(extraFigs(360))], "2026-12-07T04:00:00Z", "2026-12-14T04:30:00Z")]

  it("asks when one store is missing about what the other has extra: 5 cases, inside both weeks", () => {
    const [h] = moveHints({ weeks: owner(), dismissed: new Set() })
    expect(h).toMatchObject({ from: HW, to: GL, missing: 400, extra: 360, weekId: "c_s_hw_2026-12-07", weekKey: "2026-12-07", key: "s_hw|s_gl|rolls|2026-12-07" })
    expect(h.suggest).toEqual({ countItemId: "ci_rolls", values: [5, 0, 0], words: "5 cases", qty: 360 })
    const at = new Date(h.at)
    expect(at >= new Date("2026-12-07T05:00:00Z") && at < new Date("2026-12-14T04:30:00Z")).toBe(true)
    expect(hintTitle(h)).toBe("Potato rolls look like they went to Glendale")
    expect(hintAsk(h)).toBe("That is about 5 cases. Did Hollywood send potato rolls to Glendale this week?")
  })

  it("rounds down to whole cases, else to bags when less than a case", () => {
    const [h] = moveHints({ weeks: [wk(HW, [rollRow(missingFigs(60))]), wk(GL, [rollRow(extraFigs(50))])], dismissed: new Set() })
    expect(h.suggest).toMatchObject({ values: [0, 4, 0], words: "4 bags", qty: 48 })
  })

  it(`asks nothing when the extra is under ${HINT_EXTRA_SHARE * 100}% of the missing`, () => {
    expect(moveHints({ weeks: [wk(HW, [rollRow(missingFigs(400))]), wk(GL, [rollRow(extraFigs(199))])], dismissed: new Set() })).toEqual([])
    expect(moveHints({ weeks: [wk(HW, [rollRow(missingFigs(400))]), wk(GL, [rollRow(extraFigs(200))])], dismissed: new Set() })).toHaveLength(1)
  })

  it("asks nothing for less than one of the smallest box at either store", () => {
    expect(moveHints({ weeks: [wk(HW, [rollRow(missingFigs(11))]), wk(GL, [rollRow(extraFigs(11))])], dismissed: new Set() })).toEqual([])
    expect(moveHints({ weeks: [wk(HW, [rollRow(missingFigs(20))]), wk(GL, [rollRow(extraFigs(11))])], dismissed: new Set() })).toEqual([])
  })

  it("asks nothing when the sending store is not missing a lot, or the item has no box", () => {
    expect(moveHints({ weeks: [wk(HW, [rollRow({ ...missingFigs(400), tag: "ok" })]), wk(GL, [rollRow(extraFigs(360))])], dismissed: new Set() })).toEqual([])
    expect(moveHints({ weeks: [wk(HW, [rollRow(missingFigs(400), [], null)]), wk(GL, [rollRow(extraFigs(360))])], dismissed: new Set() })).toEqual([])
  })

  it("asks nothing when the two weeks do not overlap", () => {
    const later = wk(GL, [rollRow(extraFigs(360))], "2026-12-14T05:00:00Z", "2026-12-21T05:00:00Z", "2026-12-14")
    expect(moveHints({ weeks: [wk(HW, [rollRow(missingFigs(400))]), later], dismissed: new Set() })).toEqual([])
  })

  it("asks nothing when a move between the two stores is already in either week", () => {
    const sent = [wk(HW, [rollRow(missingFigs(400), [{ dir: "out", store: GL }])]), wk(GL, [rollRow(extraFigs(360))])]
    expect(moveHints({ weeks: sent, dismissed: new Set() })).toEqual([])
    const got = [wk(HW, [rollRow(missingFigs(400))]), wk(GL, [rollRow(extraFigs(360), [{ dir: "in", store: HW }])])]
    expect(moveHints({ weeks: got, dismissed: new Set() })).toEqual([])
  })

  it("a move to a third store does not stop the question", () => {
    const weeks = [wk(HW, [rollRow(missingFigs(400), [{ dir: "out", store: VN }])]), wk(GL, [rollRow(extraFigs(360))])]
    expect(moveHints({ weeks, dismissed: new Set() })).toHaveLength(1)
  })

  it("stays quiet once answered No, for that week only", () => {
    const no = new Set([hintKey("s_hw", "s_gl", "rolls", "2026-12-07")])
    expect(moveHints({ weeks: owner(), dismissed: no })).toEqual([])
    expect(moveHints({ weeks: owner(), dismissed: new Set([hintKey("s_hw", "s_gl", "rolls", "2026-11-30")]) })).toHaveLength(1)
  })

  it("asks about the store with the most extra, once per item", () => {
    const weeks = [wk(HW, [rollRow(missingFigs(400))]), wk(GL, [rollRow(extraFigs(250))]), wk(VN, [rollRow(extraFigs(300))])]
    const hints = moveHints({ weeks, dismissed: new Set() })
    expect(hints.map((h) => h.to.id)).toEqual(["s_vn"])
  })

  it(`shows a store at most ${HINTS_PER_STORE}, the ones it sends or receives, biggest dollars first`, () => {
    const items = ["a", "b", "c", "d"].map((id, i) => ({ ...rollRow(missingFigs(100 + i * 100)), id, name: `Item ${id}` }))
    const extras = ["a", "b", "c", "d"].map((id) => ({ ...rollRow(extraFigs(400)), id, name: `Item ${id}` }))
    const hints = moveHints({ weeks: [wk(HW, items), wk(GL, extras)], dismissed: new Set() })
    expect(hints.map((h) => h.ingredientId)).toEqual(["d", "c", "b", "a"])
    expect(hintsFor(hints, "s_gl").map((h) => h.ingredientId)).toEqual(["d", "c", "b"])
    expect(hintsFor(hints, "s_vn")).toEqual([])
  })

  it("offers one store's extra once: two stores missing, one with extra, the bigger dollars asks", () => {
    // Glendale has 360 extra; Hollywood is missing 360 ($180), Van Nuys 300 ($150).
    const weeks = [wk(HW, [rollRow(missingFigs(360))]), wk(VN, [rollRow(missingFigs(300))]), wk(GL, [rollRow(extraFigs(360))])]
    const hints = moveHints({ weeks, dismissed: new Set() })
    expect(hints.map((h) => [h.from.id, h.to.id, h.suggest.words])).toEqual([["s_hw", "s_gl", "5 cases"]])
  })

  it("offers what is left of it to the next store, as what is left", () => {
    // Glendale has 432 extra (6 cases); Hollywood takes 5 cases (360), Van Nuys the last case (72 of its 100).
    const weeks = [wk(HW, [rollRow(missingFigs(360))]), wk(VN, [rollRow(missingFigs(100))]), wk(GL, [rollRow(extraFigs(432))])]
    const hints = moveHints({ weeks, dismissed: new Set() })
    expect(hints.map((h) => [h.from.id, h.extra, h.suggest.words])).toEqual([["s_hw", 432, "5 cases"], ["s_vn", 72, "1 case"]])
  })

  it("asks only when a Yes would put the move in the receiving store's latest week, the one with the extra", () => {
    // Hollywood's week Dec 1 to Dec 8; Glendale's latest week Nov 24 to Dec 2, nothing since: a Yes would land in its open stretch.
    const weeks = [
      wk(HW, [rollRow(missingFigs(400))], "2026-12-01T06:00:00Z", "2026-12-08T06:00:00Z", "2026-12-01"),
      wk(GL, [rollRow(extraFigs(360))], "2026-11-24T05:00:00Z", "2026-12-02T05:00:00Z", "2026-11-24"),
    ]
    expect(moveHints({ weeks, dismissed: new Set(), now: new Date("2026-12-17T20:00:00Z") })).toEqual([])
  })
})
