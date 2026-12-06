// @vitest-environment jsdom
/**
 * Menu's Add-ons board: photo tiles ranked by what they cost over the range,
 * the first eight shown, and nothing priced as a bare $0.
 */
import { afterEach, describe, expect, it, vi } from "vitest"
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { writeFileSync } from "node:fs"

vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard/menu",
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}))

import { addOnsOf, type AddOnRecipe } from "@/lib/counter/add-ons"
import { MenuAddOnsBoard } from "@/app/dashboard/(counter)/menu/menu-add-ons-ui"

const R = (name: string, category: string, cost: number, uses: number, o: Partial<AddOnRecipe> = {}): AddOnRecipe => ({
  id: name, name, category, lines: 1, cost, partial: false, emptyWalk: false, uses, ...o,
})

// Shaped like 30 days of the real menu (2026-12-06).
const a = addOnsOf({
  recipes: [
    R("Loaded", "Upgrade Your Fries", 1.13, 3344),
    R("Mod: Add Lettuce", "Modifier", 0.1506, 14294),
    R("Mod: Add Sauce", "Modifier", 0.1127, 18388),
    R("Mod: Add Tomato", "Modifier", 0.1602, 10800),
    R("Mod: Chris's Way", "Modifier", 0.4382, 2824),
    R("Mod: Add Pickle", "Modifier", 0.054, 14343),
    R("Mod: Eddy's Way", "Modifier", 0.1413, 5159),
    R("Mod: Add Grilled Onion", "Modifier", 0.0286, 13372),
    R("Mod: Add Raw Onion", "Modifier", 0.0148, 5689),
    R("Mod: Remove Cheese", "Modifier", 0, 956, { lines: 0, emptyWalk: true }),
    R("Mod: Extra Crispy", "Modifier", 0, 62, { lines: 0, emptyWalk: true }),
  ],
  unmappedUses: 132,
  booked: 111150,
  rangeLabel: "Nov 6 – Dec 5",
})

afterEach(cleanup)

describe("MenuAddOnsBoard", () => {
  it("draws the biggest add-ons as photo tiles, seven first, then Show all", () => {
    const { container } = render(<MenuAddOnsBoard a={a} />)
    if (process.env.DUMP_BOARD) writeFileSync(process.env.DUMP_BOARD, container.innerHTML)
    const tiles = container.querySelectorAll(".mn-tile")
    expect(tiles).toHaveLength(7)
    expect(tiles[0].className).toContain("mn-tile--wide")
    expect(tiles[0].textContent).toContain("Loaded")
    expect(tiles[0].textContent).toContain("$3,779")
    fireEvent.click(screen.getByRole("button", { name: "Show all 9" }))
    expect(container.querySelectorAll(".mn-tile")).toHaveLength(9)
  })

  it("lists removals and hand-set add-ons in words, never as $0 tiles", () => {
    render(<MenuAddOnsBoard a={a} />)
    expect(screen.getByText(/takes its part off the plate/)).toBeTruthy()
    expect(screen.getByText(/adds nothing, set by hand/)).toBeTruthy()
    expect(screen.queryByText("$0")).toBeNull()
  })
})
