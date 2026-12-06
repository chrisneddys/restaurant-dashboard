import { describe, it, expect } from "vitest"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { ADD_ON_PHOTO_FILES, addOnPhoto, addOnsOf, isAddOn, type AddOnRecipe } from "@/lib/counter/add-ons"

const r = (o: Partial<AddOnRecipe> & { name: string }): AddOnRecipe => ({
  id: o.name,
  category: "Modifier",
  lines: 1,
  cost: 0.1,
  partial: false,
  emptyWalk: false,
  uses: 0,
  ...o,
})

describe("isAddOn", () => {
  it("counts anything rung as a modifier, not only category Modifier", () => {
    // Loaded is filed under "Upgrade Your Fries" and was the biggest add-on (2026-12-06).
    expect(isAddOn("Upgrade Your Fries", 3344)).toBe(true)
    expect(isAddOn("Slider #1 Mods", 255)).toBe(true)
    expect(isAddOn("Modifier", 0)).toBe(true)
  })
  it("leaves out drinks and shakes picked in a deal and dishes never rung on top", () => {
    expect(isAddOn("Drinks", 584)).toBe(false)
    expect(isAddOn(" drinks ", 10)).toBe(false)
    expect(isAddOn("Shakes", 468)).toBe(false)
    expect(isAddOn("A La Carte ", 0)).toBe(false)
  })
})

describe("addOnsOf", () => {
  const a = addOnsOf({
    recipes: [
      r({ name: "Loaded", category: "Upgrade Your Fries", cost: 1.13, uses: 100 }),
      r({ name: "Mod: Add Lettuce", cost: 0.15, uses: 200 }),
      r({ name: "Mod: Remove Cheese", cost: 0, lines: 0, emptyWalk: true, uses: 50 }),
      r({ name: "Mod: Extra Crispy", cost: 0, lines: 0, emptyWalk: true, uses: 5 }),
      r({ name: "Mod: Broken", cost: 0.2, partial: true, uses: 3 }),
      r({ name: "Coca Cola (20 oz cup)", category: "Drinks", cost: 0.67, uses: 40 }),
      r({ name: "Double Slider", category: "A La Carte", cost: 1.39, uses: 0 }),
    ],
    unmappedUses: 7,
    booked: 1000,
    rangeLabel: "Nov 6 – Dec 5",
  })

  it("multiplies today's cost by uses and ranks by that", () => {
    expect(a.rows.map((x) => x.name).slice(0, 2)).toEqual(["Loaded", "Add Lettuce"])
    expect(a.rows[0].spend).toBeCloseTo(113)
    expect(a.rows[0].share).toBe(1)
    expect(a.rows[1].total).toBe("$30")
    expect(a.big.value).toBe("$143")
  })

  it("never shows a removal, a hand-set zero or an unpriced add-on as a bare $0", () => {
    const by = new Map(a.rows.map((x) => [x.name, x]))
    expect(by.get("Remove Cheese")).toMatchObject({ kind: "removes", each: "Taken off the plate", total: "—", spend: 0 })
    expect(by.get("Extra Crispy")).toMatchObject({ kind: "nothing", each: "Adds nothing" })
    expect(by.get("Broken")).toMatchObject({ kind: "missing", each: "Missing a price", total: "—", tone: "bad" })
    expect(a.unpriced).toBe(1)
  })

  it("keeps drinks and plain dishes off the board", () => {
    expect(a.rows.some((x) => x.name.startsWith("Coca Cola") || x.name === "Double Slider")).toBe(false)
  })

  it("says the total is a floor when some add-ons have no recipe", () => {
    expect(a.sentence).toContain("14.3% of the food cost booked")
    expect(a.sentence).toContain("Loaded costs the most, at $113.")
    expect(a.sentence).toContain("7 more were rung on add-ons with no recipe yet")
  })
})

describe("add-on photos", () => {
  it("finds a shot for the toppings on this menu", () => {
    expect(addOnPhoto("Mod: Add Lettuce")?.full).toBe("/ingredient-photos/boston-lettuce.webp")
    expect(addOnPhoto("Mod: Add Grilled Onion")?.full).toBe("/ingredient-photos/grilled-onion.webp")
    expect(addOnPhoto("Mod: Add Raw Onion")?.full).toBe("/ingredient-photos/sweet-onion.webp")
    expect(addOnPhoto("Mod: Eddy's Way")?.full).toBe("/menu-photos/chris-n-eddy-s-slider-eddy.webp")
    expect(addOnPhoto("Loaded")?.full).toBe("/menu-photos/loaded-fries.webp")
    expect(addOnPhoto("Mod: Light Salt")).toBeNull()
  })

  it("has the files it names", () => {
    const dir = join(process.cwd(), "public", "ingredient-photos")
    const missing = ADD_ON_PHOTO_FILES.flatMap((id) => [`${id}.webp`, `${id}-thumb.webp`].filter((f) => !existsSync(join(dir, f))))
    expect(missing).toEqual([])
  })
})
