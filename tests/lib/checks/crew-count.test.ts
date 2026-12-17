import { existsSync } from "node:fs"
import path from "node:path"
import { beforeEach, describe, expect, it, vi } from "vitest"

/**
 * What the crew count sends to a phone. It is blind: the item, its picture
 * and the boxes to fill in, never an amount to copy.
 */

const db = vi.hoisted(() => ({ stockCount: { findFirst: vi.fn() }, stockCountLine: { findMany: vi.fn() }, crewMember: { findFirst: vi.fn() } }))
vi.mock("@/lib/prisma", () => ({ prisma: db }))
const countItems = vi.hoisted(() => vi.fn())
vi.mock("@/lib/counter/adapters/count", () => ({ countItems }))
const countDoneThisWeek = vi.hoisted(() => vi.fn())
vi.mock("@/lib/inventory/count-core", () => ({
  STALE_OPEN_DAYS: 7,
  countDoneThisWeek,
  // The week rule itself is `count-week.ts`'s, tested there; here this week's count is the one that matters.
  weekCounts: async (scope: unknown) => ({ previous: null, current: await countDoneThisWeek(scope) }),
  weekTargetOf: (w: { current: unknown }) => ({ done: w.current, view: { endDay: "2026-12-06", late: false, switchTo: null } }),
  weekDoneView: (d: { by: string | null }) => ({ by: d.by, day: "Sun Dec 6" }),
}))

import { countName, countPhoto, loadCrewCount } from "@/lib/checks/count"
import { countLink, countTextBody } from "@/lib/checks/text"

const store = { id: "s1", name: "Glendale", accountId: "acc1" }

const beef = {
  id: "ci-beef",
  area: "fridge",
  canonicalIngredientId: "ing-beef",
  layers: [
    { label: "Cases", qty: 80.4, of: "lb", per: 80.4, quarters: true },
    { label: "Chubs", qty: 0, of: "lb", per: 0, quarters: false, unsized: true },
    { label: "Trays of patties", qty: 19.125, of: "lb", per: 19.125, quarters: true },
  ],
  canonicalIngredient: { name: "ground beef fine grnd 73/27 creekstone", recipeUnit: "lb", costPerRecipeUnit: 4.2 },
}
const rolls = {
  id: "ci-rolls",
  area: "frozen",
  canonicalIngredientId: "ing-rolls",
  layers: [
    { label: "Cases", qty: 9, of: "Bags", per: 72, quarters: false },
    { label: "Bags", qty: 8, of: "each", per: 8, quarters: false },
  ],
  canonicalIngredient: { name: "martins bread potato roll sandwich 3.5 inch", recipeUnit: "each", costPerRecipeUnit: 0.4 },
}

beforeEach(() => {
  vi.clearAllMocks()
  countItems.mockResolvedValue([rolls, beef])
  db.stockCount.findFirst.mockResolvedValue(null)
  countDoneThisWeek.mockResolvedValue(null)
  db.stockCountLine.findMany.mockResolvedValue([])
})

describe("loadCrewCount", () => {
  it("lists each item with its boxes, in the units people count in", async () => {
    const view = await loadCrewCount(store)
    expect(view.countId).toBeNull()
    const [r, b] = view.items
    expect(r.boxes).toEqual([
      { label: "Cases", holds: "9 Bags", quarters: false },
      { label: "Bags", holds: null, quarters: false },
    ])
    // A weight is not something to count by: no "holds 80.4 lb" on the phone.
    expect(b.boxes).toEqual([
      { label: "Cases", holds: null, quarters: true },
      { label: "Chubs", holds: null, quarters: false },
      { label: "Trays of patties", holds: null, quarters: true },
    ])
    expect(r.photo).toBe("/count-photos/rolls.jpg")
    expect(b.areaLabel).toBe("Refrigeration")
  })

  it("is blind: no cost, expected amount, last count or recipe-unit total reaches the phone", async () => {
    const view = await loadCrewCount(store)
    const text = JSON.stringify(view)
    expect(text).not.toMatch(/cost|expected|estimat|last|per"|80\.4|19\.125|4\.2/i)
    expect(Object.keys(view).sort()).toEqual(["countId", "items", "storeName", "week", "weekDone"])
    expect(Object.keys(view.items[0]).sort()).toEqual(["area", "areaLabel", "boxes", "id", "name", "photo", "values"])
  })

  it("puts back what is already saved on this store's open count", async () => {
    db.stockCount.findFirst.mockResolvedValue({
      id: "count1",
      lines: [{ breakdown: { "ci-rolls": [2, 5], "ci-beef": [1] } }],
    })
    const view = await loadCrewCount(store)
    expect(view.countId).toBe("count1")
    expect(view.items[0].values).toEqual([2, 5])
    // Beef has three boxes; a saved row of one no longer fits and is not shown.
    expect(view.items[1].values).toBeNull()
    const where = db.stockCount.findFirst.mock.calls[0][0].where
    expect(where).toMatchObject({ storeId: "s1", store: { accountId: "acc1" }, status: "IN_PROGRESS" })
  })

  it("says the week's count is in, and offers no count to save into", async () => {
    db.stockCount.findFirst.mockResolvedValue({ id: "left-open", lines: [] })
    countDoneThisWeek.mockResolvedValue({ id: "done1", at: new Date("2026-12-06T20:00:00Z"), by: "Levon Gambaryan" })
    const view = await loadCrewCount(store)
    expect(view.weekDone?.by).toBe("Levon Gambaryan")
    expect(view.weekDone?.day).toMatch(/Dec 6/)
    expect(view.countId).toBeNull()
    expect(countDoneThisWeek).toHaveBeenCalledWith({ accountId: "acc1", storeId: "s1" })
  })

  it("shows what the sent count holds, and which items were changed after sending, so one can still be changed", async () => {
    // A count left open from before holds other numbers: they are not what is shown.
    db.stockCount.findFirst.mockResolvedValue({ id: "left-open", lines: [{ breakdown: { "ci-rolls": [9, 9] } }] })
    countDoneThisWeek.mockResolvedValue({ id: "done1", at: new Date("2026-12-06T20:00:00Z"), by: "Levon Gambaryan" })
    db.stockCountLine.findMany.mockResolvedValue([
      { breakdown: { "ci-rolls": [4, 1], __changes: { log: [{ at: "2026-12-07T05:40:00.000Z", by: "Levon G.", why: "more", item: "ci-rolls", from: [2, 1], to: [4, 1], qtyFrom: 152, qtyTo: 296 }] } } },
      { breakdown: { "ci-beef": [1, 2, 0.5] } },
    ])
    const view = await loadCrewCount(store)
    expect(db.stockCountLine.findMany).toHaveBeenCalledWith({ where: { stockCountId: "done1" }, select: { breakdown: true } })
    expect(view.weekDone).toEqual({ by: "Levon Gambaryan", day: "Sun Dec 6", countId: "done1" })
    expect(view.countId).toBeNull()
    // What it holds now, and beside it the numbers as they were sent.
    expect(view.items[0]).toMatchObject({ id: "ci-rolls", values: [4, 1], changed: true, sent: [2, 1] })
    expect(view.items[1]).toMatchObject({ id: "ci-beef", values: [1, 2, 0.5] })
    expect(view.items[1]).not.toHaveProperty("changed")
    // Still blind: who changed what and by how much stays on the server.
    expect(JSON.stringify(view)).not.toMatch(/qtyFrom|152|296|Levon G\./)
  })

  it("does not read a sent count's lines while the week's count is still open", async () => {
    await loadCrewCount(store)
    expect(db.stockCountLine.findMany).not.toHaveBeenCalled()
  })

  it("leaves out an item with no recipe unit", async () => {
    countItems.mockResolvedValue([{ ...rolls, canonicalIngredient: { ...rolls.canonicalIngredient, recipeUnit: null } }])
    expect((await loadCrewCount(store)).items).toEqual([])
  })
})

describe("countPhoto", () => {
  it("names only pictures that exist", () => {
    for (const name of ["ground beef x", "potato roll", "potato fry", "sauce cup", "house sauce", "american cheese", "pickle chip", "onion", "tomato", "lettuce", "soft serve", "butter", "shortening", "coke mexican", "fanta mexican", "sprite mexican", "cup pet", "paper patty", "peppers whole yellow", "syrup x", "foam hinged white 9x6"]) {
      const photo = countPhoto(name)
      expect(photo, name).not.toBeNull()
      expect(existsSync(path.join(process.cwd(), "public", photo!)), photo!).toBe(true)
    }
  })

  it("matches the short list by invoice name, and has none for the rest", () => {
    expect(countPhoto("ground beef 73/27 halal creekstone")).toBe("/count-photos/beef.jpg")
    expect(countPhoto("soda sprite mexican glass crv inc")).toBe("/count-photos/sprite.jpg")
    expect(countPhoto("chris & eddy's house sauce cup 1.5 oz")).toBe("/count-photos/saucecup.jpg")
    expect(countPhoto("greeno cup pet 20 oz c&d pet")).toBe("/count-photos/cups.jpg")
    expect(countPhoto("chris & eddy's house sauce")).toBe("/count-photos/sauce.jpg")
    expect(countPhoto("syrup coca cola classic")).toBe("/count-photos/syrup.jpg")
    expect(countPhoto("lyon medium syrup strawberry rtu")).toBeNull()
    expect(countPhoto("peppers whole yellow")).toBe("/count-photos/peppers.jpg")
    expect(countPhoto("container foam hinged white 9x6.5x2.5")).toBe("/count-photos/foambox.jpg")
    expect(countPhoto("kosher flake coarse salt")).toBeNull()
  })
})

describe("countName", () => {
  it("tells apart items that would otherwise read alike", () => {
    expect(countName("ground beef 73/27 halal creekstone")).toBe("Halal ground beef")
    expect(countName("ground beef fine grnd 73/27 creekstone")).toBe("Ground beef")
    expect(countName("syrup coca cola classic")).toBe("Coke syrup")
    expect(countName("syrup coca cola zero sugar")).toBe("Coke Zero syrup")
    expect(countName("american cheese yellow 160")).toBe("American cheese")
  })
})

describe("the count text message", () => {
  it("carries the count link and the PIN, in English and Spanish", () => {
    expect(countLink("https://x.test/checks/glendale-abc123/")).toBe("https://x.test/checks/glendale-abc123/inventory")
    expect(countLink("")).toBe("")
    const body = countTextBody({ firstName: "Ana", storeName: "Glendale", pin: "4829", link: "https://x.test/checks/glendale-abc123" })
    expect(body).toContain("https://x.test/checks/glendale-abc123/inventory")
    expect(body).toContain("4829")
    expect(body).toContain("Hola Ana")
  })
})
