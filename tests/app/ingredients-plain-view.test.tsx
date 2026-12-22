// @vitest-environment jsdom
/**
 * The Ingredients tabs, drawn from what `ingredientsPlainOf` returns, so a
 * field a tab reads and the builder does not write fails here rather than on
 * the owner's screen.
 */
import { describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen, within } from "@testing-library/react"

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/dashboard/ingredients",
  useSearchParams: () => new URLSearchParams("tab=prices&item=tom"),
}))

import { ingredientsPlainOf, type IngredientsPlainInput } from "@/lib/counter/ingredients-plain"
import type { ShownMove } from "@/lib/counter/shown-unit"
import { IngredientsFixList, IngredientsPlainHead, IngredientsSummaryTab } from "@/app/dashboard/(counter)/ingredients/ingredients-plain-ui"
import { IngredientsPricesTab } from "@/app/dashboard/(counter)/ingredients/ingredients-prices-tab"
import { IngredientsPantryTab, IngredientsSpendTab } from "@/app/dashboard/(counter)/ingredients/ingredients-pantry-spend"

const DAY = new Date("2026-11-28T00:00:00.000Z")
const ago = (n: number) => new Date(DAY.getTime() - n * 86_400_000)

const move = (id: string, name: string, latest: number, baseline: number, impact30: number): ShownMove => ({
  id,
  name,
  recipeUnit: "lb",
  recipes: 3,
  latest,
  latestAt: ago(0),
  setAside: [],
  baseline,
  move: (latest - baseline) / baseline,
  volume30: 200,
  boughtText: "200 lb",
  impact30,
  held: false,
  readings: [
    { at: ago(80), cost: baseline, qty: 1, key: "a", shape: 1 },
    { at: ago(30), cost: baseline, qty: 1, key: "a", shape: 1 },
    { at: ago(2), cost: latest, qty: 1, key: "a", shape: 1 },
  ],
  packVaries: false,
})

const LB = { noun: "lb", one: "lb", per: 1, whole: false }

const input: IngredientsPlainInput = {
  day: DAY,
  total: 89,
  costed: 67,
  recipes: 57,
  moves: [
    move("beef", "ground beef fine grnd 73/27 creekstone", 3.56, 3.67, -803),
    move("tom", "imported fresh tomato bulk 5x6 fresh", 3.2, 1.5, 345),
  ],
  spend: [
    { ago: 2, storeName: "Hollywood", vendor: "Premier Meat", group: "Meat", matched: true, spend: 28386 },
    { ago: 3, storeName: "Van Nuys", vendor: "Sysco", group: "Produce", matched: true, spend: 4101 },
    { ago: 3, storeName: "Glendale", vendor: "Sysco", group: null, matched: false, spend: 8989 },
    { ago: 45, storeName: "Hollywood", vendor: "Sysco", group: "Meat", matched: true, spend: 30000 },
  ],
  pantry: [
    { id: "beef", name: "ground beef fine grnd 73/27 creekstone", category: "Meat", recipes: 6, cost: 3.56, shown: LB },
    { id: "tom", name: "imported fresh tomato bulk 5x6 fresh", category: "Produce", recipes: 1, cost: 3.2, shown: LB },
  ],
  unmatched: { lines: 129, spend: 8989, products: 40, biggest: "Ground Beef 73/27 Halal Creekstone" },
}
const p = ingredientsPlainOf(input)

describe("Ingredients made plain", () => {
  it("leads with the sentence, the ring and 30 days of supplies", () => {
    render(<IngredientsPlainHead p={p} />)
    expect(screen.getByText(/Ground beef is 3% cheaper than usual/)).toBeTruthy()
    expect(screen.getByRole("img", { name: "67 of 89 ingredients have a cost" })).toBeTruthy()
    expect(screen.getByText("Supplies, last 30 days")).toBeTruthy()
    expect(screen.getByText("22 ingredients without a cost")).toBeTruthy()
  })

  it("puts the biggest moves on Summary as photo cards with their money", () => {
    render(<IngredientsSummaryTab p={p} />)
    const beef = screen.getByRole("button", { name: /Ground beef: \$3\.56 a lb/ })
    expect(within(beef).getByText("−$803")).toBeTruthy()
    expect(screen.getByText("Supplies each week")).toBeTruthy()
    expect(screen.getByText("Not matched yet")).toBeTruthy()
  })

  it("opens Prices on the ingredient the address names, and switches sides", () => {
    render(<IngredientsPricesTab p={p} />)
    expect(screen.getByRole("heading", { name: "Tomatoes" })).toBeTruthy()
    expect(screen.getByRole("img", { name: /Tomatoes, price per lb each week/ })).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Coming down · 1" }))
    expect(screen.getByRole("button", { name: /Ground beef: \$3\.56 a lb/ })).toBeTruthy()
  })

  it("fades the pantry cards outside the picked group", () => {
    const { container } = render(<IngredientsPantryTab p={p} />)
    fireEvent.click(screen.getByRole("button", { name: "Produce" }))
    const dim = container.querySelectorAll('[data-dim="true"]')
    expect(dim).toHaveLength(1)
    expect(dim[0].textContent).toContain("Ground beef")
  })

  it("draws spend by store and vendor, and the map", () => {
    render(<IngredientsSpendTab p={p} />)
    expect(screen.getByText("Hollywood")).toBeTruthy()
    expect(screen.getAllByRole("img", { name: /flow into 89 ingredients/ }).length).toBeGreaterThan(0)
  })

  it("lists what to fix", () => {
    render(<IngredientsFixList p={p} />)
    expect(screen.getByText("129 invoice lines match no ingredient")).toBeTruthy()
  })
})
