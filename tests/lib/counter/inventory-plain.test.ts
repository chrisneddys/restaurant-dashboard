import { describe, expect, it } from "vitest"
import type { Layer } from "@/lib/counter/count-layers"
import {
  MISSING_A_LOT_SHARE, barShares, missingALotWords, cantReason, deltaWords, displayUnit, inUnit, isLate, itemWhy, minutesTaken, plainItem, plainStatus,
  qtyWords, singular, storeAccent, storeSentence, tallyOf, typedWords, weekLabel, weekStartsBetween, whoWords, worstFirst,
  type FlowFacts, type FlowWhy, type UnitPick,
} from "@/lib/counter/inventory-plain"

const layer = (label: string, per: number, of = "", unsized = false): Layer => ({ label, qty: 1, of, per, quarters: false, ...(unsized ? { unsized: true } : {}) })
const WHY: FlowWhy = { start: "entered", end: "entered", bills: "ok", unreadable: [], recipe: "ok", unsizedBox: null }
const BUNS: UnitPick = { ok: true, unit: { noun: "buns", one: "bun", per: 1, whole: true } }
const flow = (f: Partial<FlowFacts>): FlowFacts => ({ start: 100, cameIn: 1700, end: 25, sold: 1500, trim: 0, logged: 0, short: 275, shortDollars: 115.5, rough: false, ...f })

describe("the unit an item is shown in", () => {
  it("a thing counted one by one is that thing, plural", () => {
    expect(displayUnit({ name: "martins bread potato roll sandwich 3.5 inch", recipeUnit: "each", layers: [] })).toEqual({ ok: true, unit: { noun: "buns", one: "bun", per: 1, whole: true } })
    expect(displayUnit({ name: "american cheese yellow 160", recipeUnit: "ea", layers: [] })).toMatchObject({ ok: true, unit: { noun: "slices" } })
    expect(displayUnit({ name: "greeno cup pet 20 oz c&d pet", recipeUnit: "ct", layers: [] })).toMatchObject({ ok: true, unit: { noun: "cups", one: "cup" } })
    expect(displayUnit({ name: "Gloves", recipeUnit: "each", layers: [] })).toMatchObject({ ok: true, unit: { noun: "gloves", one: "glove" } })
    expect(displayUnit({ name: "Mystery", recipeUnit: "each", layers: [] })).toMatchObject({ ok: true, unit: { noun: "pieces", one: "piece" } })
  })

  it("lb stays lb, and an item weighed loose is shown in lb whatever its recipe unit", () => {
    expect(displayUnit({ name: "Tomatoes", recipeUnit: "lb", layers: [] })).toMatchObject({ ok: true, unit: { noun: "lb", per: 1, whole: false } })
    const beef = displayUnit({ name: "ground beef", recipeUnit: "oz", layers: [layer("Cases", 1280, "Chubs"), layer("Chubs", 160, "lb"), layer("Loose (lb)", 16, "lb")] })
    expect(beef).toMatchObject({ ok: true, unit: { noun: "lb", per: 16 } })
  })

  it("otherwise the smallest box with a size, never ml, oz or leaf", () => {
    expect(displayUnit({ name: "Coke", recipeUnit: "ml", layers: [layer("Cases", 12000, "Bottles"), layer("Bottles", 500, "ml"), layer("Loose (ml)", 1, "ml")] }))
      .toEqual({ ok: true, unit: { noun: "bottles", one: "bottle", per: 500, whole: false } })
    expect(displayUnit({ name: "Soft serve", recipeUnit: "oz", layers: [layer("Cartons", 64, "oz")] })).toMatchObject({ ok: true, unit: { noun: "cartons", one: "carton" } })
    expect(displayUnit({ name: "Coke syrup", recipeUnit: "gal", layers: [layer("Boxes", 5, "gal")] })).toMatchObject({ ok: true, unit: { noun: "boxes", one: "box" } })
    expect(displayUnit({ name: "Lettuce", recipeUnit: "leaf", layers: [layer("Cases", 228, "Heads"), layer("Heads", 19, "leaf")] })).toMatchObject({ ok: true, unit: { noun: "heads", one: "head", per: 19 } })
    // Fries ship in bags of 4.5 lb: the bag is the thing, not the pound.
    expect(displayUnit({ name: "Fries", recipeUnit: "oz", layers: [layer("Cases", 432, "Bags"), layer("Bags", 72, "lb")] })).toMatchObject({ ok: true, unit: { noun: "bags" } })
  })

  it("with no sized box it can't be told, and says why", () => {
    const p = displayUnit({ name: "Pickle chips", recipeUnit: "chip", layers: [layer("Buckets", 0, "chip", true)] })
    expect(p.ok).toBe(false)
    expect(p.ok ? "" : p.reason).toMatch(/Sizes and list/)
    expect(p.ok ? "" : p.reason).not.toMatch(/count/i)
  })

  it("rounds whole for counted things, one decimal for boxes and lb", () => {
    expect(inUnit(1799.6, { noun: "buns", one: "bun", per: 1, whole: true })).toBe(1800)
    expect(inUnit(1750, { noun: "bottles", one: "bottle", per: 500, whole: false })).toBe(3.5)
    expect(inUnit(1000, { noun: "bottles", one: "bottle", per: 300, whole: false })).toBe(3.3)
    expect(qtyWords(1, { noun: "buns", one: "bun" })).toBe("1 bun")
    expect(qtyWords(1800, { noun: "buns", one: "bun" })).toBe("1,800 buns")
    expect(singular("boxes")).toBe("box")
    expect(singular("patties")).toBe("patty")
  })
})

describe("one item's week", () => {
  it("had is start + came in, sold adds measured trim, missing is the flow's short", () => {
    const f = plainItem(flow({ trim: 20, short: 255 }), WHY, BUNS)
    expect(f).toMatchObject({ start: 100, bought: 1700, had: 1800, sold: 1520, left: 25, missing: 255, tag: "missing", reason: null })
  })

  it("missing a lot is above the one named share of had", () => {
    expect(MISSING_A_LOT_SHARE).toBe(0.1)
    expect(plainStatus({ had: 100, sold: 80, left: 10, missing: 10 })).toBe("ok")
    expect(plainStatus({ had: 100, sold: 79, left: 10, missing: 11 })).toBe("missing")
  })

  it("over-ordered when more is left than sold, unless a lot is missing", () => {
    expect(plainStatus({ had: 100, sold: 40, left: 55, missing: 5 })).toBe("over")
    expect(plainStatus({ had: 100, sold: 30, left: 50, missing: 20 })).toBe("missing")
  })

  it("a short below zero is more on the shelf than expected, and adds up", () => {
    const f = plainItem(flow({ short: -40, shortDollars: -16 }), WHY, BUNS)
    expect(f.tag).toBe("ok")
    expect(f.missing).toBe(0)
    expect(f.extra).toBe(40)
    expect(f.dollars).toBeNull()
    expect(itemWhy(f, BUNS.ok ? BUNS.unit : null)).toMatch(/more on the shelf than expected/)
  })

  it("any unknown input is can't tell yet, with the plain reason, never a guess", () => {
    const f = plainItem(flow({ cameIn: null, short: null, shortDollars: null }), { ...WHY, bills: "unreadable", unreadable: ["CS 6/5 LB"] }, BUNS)
    expect(f.tag).toBe("cant")
    expect(f.missing).toBeNull()
    expect(f.reason).toMatch(/CS 6\/5 LB/)
    expect(cantReason({ ...WHY, start: "unsized", unsizedBox: "Buckets" })).toMatch(/^Entered in buckets/)
    expect(cantReason({ ...WHY, recipe: "none" })).toMatch(/No recipe/)
    const noUnit = plainItem(flow({}), WHY, { ok: false, reason: "no box" })
    expect(noUnit).toMatchObject({ tag: "cant", reason: "no box", had: null })
  })

  it("the bar's parts share the whole, and the missing part is never negative", () => {
    expect(barShares({ sold: 50, logged: 0, left: 25, missing: 25 })).toEqual({ sold: 0.5, logged: 0, moved: 0, left: 0.25, missing: 0.25 })
    // A store that sent stock away draws it as moved, not as sold.
    expect(barShares({ sold: 40, logged: 0, left: 20, missing: 0, movedOut: 40 })).toEqual({ sold: 0.4, logged: 0, moved: 0.4, left: 0.2, missing: 0 })
    expect(barShares({ sold: null, logged: 0, left: 1, missing: 1 })).toBeNull()
  })
})

describe("a store's week", () => {
  const items = [
    { name: "Buns", tag: "missing" as const, dollars: 200 },
    { name: "Sauce", tag: "missing" as const, dollars: 97 },
    { name: "Soft serve", tag: "over" as const, dollars: null },
    { name: "Cheese", tag: "ok" as const, dollars: 3 },
    { name: "Pickles", tag: "cant" as const, dollars: null },
  ]
  it("tallies and sorts worst first", () => {
    expect(tallyOf(items)).toEqual({ missing: 2, over: 1, ok: 1, cant: 1, missingALotDollars: 297, allMissingDollars: 300 })
    expect(worstFirst(items).map((i) => i.name)).toEqual(["Buns", "Sauce", "Soft serve", "Pickles", "Cheese"])
  })

  it("says the week in one sentence", () => {
    const t = { missing: 2, over: 1, ok: 14, cant: 0, missingALotDollars: 297, allMissingDollars: 320 }
    expect(storeSentence({ store: "Glendale", latest: true, tally: t, before: { ...t, missingALotDollars: 50, allMissingDollars: 88 } })).toBe(
      "Last week at Glendale, 14 items add up, 2 are missing a lot (about $297 of food) and 1 looks over-ordered. The week before, about $88 was missing.",
    )
    expect(storeSentence({ store: "Glendale", latest: false, tally: { ...t, ok: 1, missing: 1, over: 2, cant: 3 }, before: null })).toBe(
      "That week at Glendale, 1 item adds up, 1 is missing a lot (about $297 of food) and 2 look over-ordered. 3 can't be told yet.",
    )
  })

  it("puts beside \"missing a lot\" only the dollars of the items missing a lot", () => {
    // Every item is a little short, none a lot: $120 of food in all, nothing missing a lot.
    const t = tallyOf([
      { tag: "ok", dollars: 70 },
      { tag: "over", dollars: 50 },
    ])
    expect(t).toMatchObject({ missing: 0, missingALotDollars: null, allMissingDollars: 120 })
    expect(missingALotWords(t)).toBe("0 missing a lot")
    expect(storeSentence({ store: "Glendale", latest: true, tally: t, before: null })).toContain("0 are missing a lot and")
    expect(storeSentence({ store: "Glendale", latest: true, tally: t, before: null })).not.toMatch(/\$120/)
    // Missing a lot: only theirs.
    const u = tallyOf([
      { tag: "missing", dollars: 297.2 },
      { tag: "ok", dollars: 30 },
    ])
    expect(missingALotWords(u)).toBe("1 missing a lot · about $297")
    expect(missingALotWords({ missing: 0, missingALotDollars: 120 })).toBe("0 missing a lot")
  })

  it("says the change from the week before", () => {
    expect(deltaWords(256, 37)).toEqual({ words: "▲ 219 more missing than the week before", dir: "up" })
    expect(deltaWords(3, 15)?.words).toBe("▼ 12 fewer missing than the week before")
    expect(deltaWords(3, 3)?.words).toBe("same as the week before")
    expect(deltaWords(null, 3)).toBeNull()
  })
})

describe("weeks and who took each inventory", () => {
  it("labels the stretch between two inventories by its days", () => {
    // Sun Dec 6 10 pm LA to Sun Dec 13 10 pm LA.
    expect(weekLabel("2026-12-07T06:00:00Z", "2026-12-14T06:00:00Z")).toBe("Dec 7 to Dec 13")
  })

  it("says who, when and how long, and marks one done after its week ended", () => {
    // Filed in the week ending Mon Dec 14 4 am; done Mon Dec 14 10 am.
    expect(isLate("2026-12-14T05:00:00Z", "2026-12-14T18:00:00Z")).toBe(true)
    expect(isLate("2026-12-14T05:00:00Z", "2026-12-14T05:40:00Z")).toBe(false)
    expect(minutesTaken("2026-12-14T05:00:00Z", "2026-12-14T05:34:00Z")).toBe(34)
    expect(minutesTaken("2026-12-14T05:00:00Z", null)).toBeNull()
    const said = whoWords({ at: "2026-12-14T06:02:00Z", doneAt: "2026-12-14T06:02:00Z", by: "Maria", minutes: 34, late: true })
    expect(said).toBe("Finished Sun 10:02 pm by Maria · took 34 min · finished late, filed to this week")
    expect(said).not.toMatch(/count/i)
  })

  it("prints when it was really done, not the filing stamp", () => {
    // Filed to the week ending Sun Dec 13 (3:59 am Mon Dec 14 LA), really done Mon Dec 14 10:13 am LA.
    const said = whoWords({ at: "2026-12-14T11:59:00Z", doneAt: "2026-12-14T18:13:00Z", by: "Ana", minutes: 40, late: true })
    expect(said).toBe("Finished Mon 10:13 am by Ana · took 40 min · finished late, filed to this week")
    expect(whoWords({ at: "2026-12-14T11:59:00Z", doneAt: "2026-12-14T18:13:00Z", by: null, minutes: null, late: true }, { long: true })).toBe(
      "Finished Mon Dec 14, 10:13 am · finished late, filed to this week",
    )
  })

  it("leaves \"took\" out past three hours: it was left open, not counted that long", () => {
    expect(minutesTaken("2026-12-13T20:00:00Z", "2026-12-13T23:00:00Z")).toBe(180)
    expect(minutesTaken("2026-12-13T20:00:00Z", "2026-12-13T23:01:00Z")).toBeNull()
    expect(minutesTaken("2026-12-10T20:00:00Z", "2026-12-13T23:00:00Z")).toBeNull()
  })

  it("an inventory done on time but sent days later is not late", () => {
    // Counted Sun Dec 13 10 pm LA (its last line), sent Wed Dec 16: its real time is the last line.
    expect(isLate("2026-12-14T06:00:00Z", "2026-12-14T06:00:00Z")).toBe(false)
  })

  it("lists every inventory week from the oldest to now, newest first", () => {
    const weeks = weekStartsBetween(new Date("2026-11-20T20:00:00Z"), new Date("2026-12-09T20:00:00Z"))
    expect(weeks).toHaveLength(4)
    expect(weeks[0].getTime()).toBeGreaterThan(weeks[1].getTime())
  })

  it("gives each store its colour by its place, round again past three", () => {
    expect([0, 1, 2, 3].map(storeAccent)).toEqual(["var(--ct-store-1)", "var(--ct-store-2)", "var(--ct-store-3)", "var(--ct-store-1)"])
  })

  it("says an inventory line as it was typed", () => {
    const buns = BUNS.ok ? BUNS.unit : null
    expect(typedWords([{ label: "Cases", qty: 2 }, { label: "Bags", qty: 2 }, { label: "Loose (each)", qty: 2 }], buns)).toBe("2 cases + 2 bags + 2 loose buns")
    expect(typedWords([{ label: "Cases", qty: 1 }, { label: "Loose (lb)", qty: 2.5 }], null)).toBe("1 case + 2.5 loose lb")
    expect(typedWords([], null)).toBe("none")
    const said = (label: string) => [1, 3].map((qty) => typedWords([{ label, qty }], buns))
    expect(said("Opened")).toEqual(["1 opened", "3 opened"])
    expect(said("Loose")).toEqual(["1 loose", "3 loose"])
    expect(said("Trays of patties")).toEqual(["1 tray of patties", "3 trays of patties"])
    expect(said("Cases of sauce bags")).toEqual(["1 case of sauce bags", "3 cases of sauce bags"])
    expect(said("Loose patties")).toEqual(["1 loose patty", "3 loose patties"])
    expect(said("Trays")).toEqual(["1 tray", "3 trays"])
  })
})
