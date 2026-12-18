// The delivery packs ring a topping once for the whole box; the kitchen puts
// it on every slider. This pins which lines are multiplied, and by what.

import { describe, it, expect } from "vitest"

import {
  FRIES_UPGRADE_HEADER,
  PACKS,
  SLIDER_TOPPINGS_HEADER,
  packAddOnKind,
  packToppingMultiplier,
} from "@/lib/pack-toppings"
import { packToppingMultiplierSql } from "@/lib/pack-toppings-sql"
import { Prisma } from "@/generated/prisma/client"

describe("packToppingMultiplier", () => {
  it("counts a slider topping once per slider on each pack", () => {
    const m = (parent: string) => packToppingMultiplier(parent, "Add Sauce", SLIDER_TOPPINGS_HEADER)
    expect(m("2 Sliders and Fries")).toBe(2)
    expect(m("2 Triples and Fries")).toBe(2)
    expect(m("The Triple Pack")).toBe(3)
    expect(m("The Family Box")).toBe(4)
  })

  it("counts a fries upgrade once per fries: two on the Family Box, one elsewhere", () => {
    const m = (parent: string, name = "Loaded") => packToppingMultiplier(parent, name, FRIES_UPGRADE_HEADER)
    expect(m("The Family Box")).toBe(2)
    expect(m("The Family Box", "Add Cheese")).toBe(2)
    expect(m("The Triple Pack")).toBe(1)
    expect(m("2 Sliders and Fries")).toBe(1)
    expect(m("2 Triples and Fries")).toBe(1)
  })

  it("leaves everything that is not a listed pack at one", () => {
    for (const parent of [
      "2 Slider Combo", // in store: already rung once per slider
      "1 Slider and Fries",
      "Combo 3",
      "Double Slider",
      "2 Grilled Cheeses and Fries", // grilled cheeses do not get slider toppings
      "",
    ]) {
      expect(packToppingMultiplier(parent, "Add Sauce", SLIDER_TOPPINGS_HEADER)).toBe(1)
      expect(packToppingMultiplier(parent, "Loaded", FRIES_UPGRADE_HEADER)).toBe(1)
    }
    expect(packToppingMultiplier(null, "Add Sauce", null)).toBe(1)
    expect(packToppingMultiplier(undefined, "Add Sauce", null)).toBe(1)
  })

  it("matches the pack name whatever its case or padding", () => {
    expect(packToppingMultiplier(" the triple pack ", "Add Lettuce", SLIDER_TOPPINGS_HEADER)).toBe(3)
  })

  it("sorts a headerless line by its name", () => {
    expect(packToppingMultiplier("The Family Box", "Loaded", null)).toBe(2)
    expect(packToppingMultiplier("The Family Box", "Add Cheese", null)).toBe(2)
    expect(packToppingMultiplier("The Family Box", "Loaded - Cheese & Sauce Only", null)).toBe(2)
    expect(packToppingMultiplier("The Family Box", "Add Sauce", null)).toBe(4)
    expect(packToppingMultiplier("The Family Box", "Remove Cheese", null)).toBe(4)
    expect(packToppingMultiplier("The Family Box", "Add Extra Sliced Cheese", null)).toBe(4)
    expect(packToppingMultiplier("The Family Box", " Add Sauce", "")).toBe(4)
  })

  it("lets the header win over the name, and leaves an unknown group at one", () => {
    // "Add Cheese" under the toppings header would be a slider's cheese.
    expect(packAddOnKind("Add Cheese", SLIDER_TOPPINGS_HEADER)).toBe("slider")
    expect(packAddOnKind("Add Sauce", FRIES_UPGRADE_HEADER)).toBe("fries")
    expect(packAddOnKind("Coke", "Pick a Drink")).toBe("other")
    expect(packToppingMultiplier("The Triple Pack", "Coke", "Pick a Drink")).toBe(1)
  })

  it("lists each pack once, with at least two sliders", () => {
    expect(new Set(PACKS.map((p) => p.name.toLowerCase())).size).toBe(PACKS.length)
    for (const p of PACKS) {
      expect(p.sliders).toBeGreaterThanOrEqual(2)
      expect(p.fries).toBeGreaterThanOrEqual(1)
    }
  })
})

describe("packToppingMultiplierSql", () => {
  const q = packToppingMultiplierSql({
    parentName: Prisma.sql`i."name"`,
    subName: Prisma.sql`s."name"`,
    subHeader: Prisma.sql`s."subHeader"`,
  })
  const PATTERN = "^(loaded\\M.*|add cheese)$"

  it("is built from the same table: one branch per pack, with its counts", () => {
    expect(q.sql.match(/WHEN lower\(btrim\(i\."name"\)\) = /g)).toHaveLength(PACKS.length)
    for (const p of PACKS) {
      const at = q.values.indexOf(p.name.toLowerCase())
      expect(at).toBeGreaterThanOrEqual(0)
      // One branch's values, in order.
      expect(q.values.slice(at, at + 7)).toEqual([
        p.name.toLowerCase(),
        FRIES_UPGRADE_HEADER.toLowerCase(),
        PATTERN,
        p.fries,
        SLIDER_TOPPINGS_HEADER.toLowerCase(),
        PATTERN,
        p.sliders,
      ])
    }
  })

  it("tests a headerless name with the code's own pattern, in Postgres's dialect", () => {
    // \\M is Postgres's word end, where the code's pattern has \\b.
    expect(PATTERN).toBe("^(loaded\\M.*|add cheese)$")
    expect(q.sql).toContain("~* ")
    expect(q.sql.trimEnd().endsWith("ELSE 1 END)")).toBe(true)
  })
})
