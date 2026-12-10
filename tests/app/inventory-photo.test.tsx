// @vitest-environment jsdom
/**
 * An item's picture on Inventory's screens (DESIGN.md "Pictures and motion
 * that explain" 1): the photo the owner uploaded for the ingredient first,
 * then the studio shot the app ships for it, then its first letter on a tile,
 * never a blank.
 */
import { afterEach, describe, expect, it, vi } from "vitest"
import { cleanup, fireEvent, render } from "@testing-library/react"

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), replace: vi.fn(), push: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/dashboard/count",
  useSearchParams: () => new URLSearchParams(),
}))

import { Photo } from "@/app/dashboard/(counter)/count/inventory-ui"

afterEach(cleanup)

// On the static map: the app ships a studio shot of it.
const TOMATO = "imported fresh tomato bulk 5x6 fresh"

describe("an item's photo", () => {
  it("an uploaded photo wins over the static map", () => {
    const { container } = render(<Photo rawName={TOMATO} name="Tomatoes" ingredientId="i_tom" hasPhoto />)
    const img = container.querySelector("img")!
    expect(img.getAttribute("src")).toBe("/api/canonical-ingredients/i_tom/photo")
    // Decorative: the name sits beside it.
    expect(img.getAttribute("alt")).toBe("")
    expect(img.getAttribute("loading")).toBe("lazy")
    // A fixed size, so nothing moves when it lands.
    expect(img.getAttribute("width")).toBe("40")
    expect(img.getAttribute("height")).toBe("40")
  })

  it("the large photo is drawn at its own size", () => {
    const { container } = render(<Photo rawName={TOMATO} name="Tomatoes" ingredientId="i_tom" hasPhoto lg />)
    const img = container.querySelector("img")!
    expect(img.getAttribute("width")).toBe("48")
    expect(img.className).toContain("ih-img--lg")
  })

  it("with no upload, the static map's shot", () => {
    const { container } = render(<Photo rawName={TOMATO} name="Tomatoes" ingredientId="i_tom" hasPhoto={false} />)
    expect(container.querySelector("img")?.getAttribute("src")).toBe("/ingredient-photos/tomato-thumb.webp")
  })

  it("an upload the storage cannot serve falls back to the static map", () => {
    const { container } = render(<Photo rawName={TOMATO} name="Tomatoes" ingredientId="i_tom" hasPhoto />)
    fireEvent.error(container.querySelector("img")!)
    expect(container.querySelector("img")?.getAttribute("src")).toBe("/ingredient-photos/tomato-thumb.webp")
  })

  it("no photo anywhere → the initial", () => {
    const { container } = render(<Photo rawName="patty paper" name="Patty paper" ingredientId="i_paper" hasPhoto={false} />)
    expect(container.querySelector("img")).toBeNull()
    expect(container.querySelector(".ih-img")?.textContent).toBe("P")
  })

  it("without an id there is nothing to fetch, even when told there is a photo", () => {
    const { container } = render(<Photo rawName="patty paper" name="Patty paper" hasPhoto />)
    expect(container.querySelector("img")).toBeNull()
    expect(container.querySelector(".ih-img")?.textContent).toBe("P")
  })

  it("one item's failed upload does not hide the next item's own photo", () => {
    const { container, rerender } = render(<Photo rawName={TOMATO} name="Tomatoes" ingredientId="i_tom" hasPhoto />)
    fireEvent.error(container.querySelector("img")!)
    expect(container.querySelector("img")?.getAttribute("src")).toBe("/ingredient-photos/tomato-thumb.webp")
    rerender(<Photo rawName={TOMATO} name="Onions" ingredientId="i_onion" hasPhoto />)
    expect(container.querySelector("img")?.getAttribute("src")).toBe("/api/canonical-ingredients/i_onion/photo")
  })
})
