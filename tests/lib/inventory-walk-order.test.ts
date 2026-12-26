import { describe, expect, it } from "vitest"
import { stopsOf } from "@/app/checks/[code]/inventory/stops"
import { areaOf, placeOf, placesFor } from "@/lib/inventory/places"
import { PLACED, byWalk, placedOrder } from "@/lib/inventory/walk-order"

const row = (name: string, area: string, sortOrder: number) => ({ name, area, sortOrder })
const walk = (rows: ReturnType<typeof row>[]) => [...rows].sort(byWalk).map((r) => r.name)
const crew = (rows: ReturnType<typeof row>[]) =>
  stopsOf([...rows].sort(byWalk).map((r) => ({ id: r.name, name: r.name, area: r.area, areaLabel: "", photo: null, boxes: [{ label: "Cases", holds: null, quarters: false }], values: null }))).map((s) => s.id)

const shelf = [row("Gloves", "cleaning", 10), row("Cups", "packaging", 10), row("Rolls", "dry", 20), row("Buns", "dry", 10)]

describe("the walk's order", () => {
  it("leaves a list nobody has dragged as it was: area by area inside a place", () => {
    expect(walk([...shelf, row("Beef", "fridge", 5), row("Fries", "frozen", 90)])).toEqual(["Fries", "Beef", "Buns", "Rolls", "Cups", "Gloves"])
  })
  it("follows an order dragged across areas, for the owner and the crew alike", () => {
    const ids = ["Cups", "Buns", "Gloves", "Rolls"]
    const at = new Map(placedOrder(ids).map((r) => [r.id, r.sortOrder]))
    const rows = shelf.map((r) => ({ ...r, sortOrder: at.get(r.name)! }))
    expect(walk(rows)).toEqual(ids)
    expect(crew(rows)).toEqual(ids)
  })
  it("puts an item added later last, in a dragged place and in one that is not", () => {
    expect(walk([row("New", "dry", PLACED + 50), row("Cups", "packaging", PLACED + 20), row("Buns", "dry", PLACED + 40)]).at(-1)).toBe("New")
    expect(walk([row("New", "dry", PLACED + 50), ...shelf]).at(-1)).toBe("New")
  })
  it("shows the crew's syrup screen where the first syrup stands", () => {
    expect(crew([row("Coke syrup", "drinks", 20), row("Water", "drinks", 30), row("Sprite syrup", "drinks", 40), row("Mexican Coke", "drinks", 10)])).toEqual(["Mexican Coke", "syrups", "Water"])
  })
})

describe("where an item can be moved to", () => {
  it("offers only places that read back as themselves", () => {
    for (const name of ["Ground beef", "Mexican Coke", "Soda cups"]) for (const p of placesFor(name)) expect(placeOf({ name, area: areaOf(p) })).toBe(p)
    expect(placesFor("Ground beef")).toEqual(["freezer", "fridge", "dry", "drinks"])
    expect(placesFor("Mexican Coke")).toEqual(["drinks"])
  })
})
