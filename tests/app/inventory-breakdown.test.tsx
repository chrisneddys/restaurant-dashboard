// @vitest-environment jsdom
/**
 * The item breakdown: where every pound went between two inventories, line by
 * line in the order the sum is done (owner-approved mock-up, 2026-12-09):
 * Inventory of · + Came in · − Sold · − Cut off as trim · − Thrown out, logged
 * · − Theft, sent back · = Should be there · Found · Short.
 *
 * The tomato week is the mock-up's: 25 lb on the shelf, 75 lb came in, 46 lb
 * sold, trim measured at 77% kept (13.7 lb cut off), 3 lb thrown out, 30 lb
 * found, so 7.3 lb ($12) short.
 */
import { afterEach, describe, expect, it, vi } from "vitest"
import { cleanup, render } from "@testing-library/react"

const nav = vi.hoisted(() => ({ search: "", path: "/dashboard/count" }))
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), replace: vi.fn(), push: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => nav.path,
  useSearchParams: () => new URLSearchParams(nav.search),
}))

import { StoreBarStores } from "@/components/counter"
import { ready } from "@/lib/counter/section-data"
import { Breakdown } from "@/app/dashboard/(counter)/count/breakdown"
import { ItemClient } from "@/app/dashboard/(counter)/count/item/[id]/item-client"
import type { MissingRow } from "@/lib/counter/inventory-home"
import { missingRow } from "./fixtures/inventory-home"
import * as fx from "./fixtures/inventory-screens"

afterEach(cleanup)

const tomato = (over: Partial<MissingRow> = {}): MissingRow => missingRow({
  ingredientId: "i_tom", name: "Tomatoes", rawName: "imported fresh tomato bulk 5x6", unit: "lb",
  start: 25, cameIn: 75, sold: 46, trim: { state: "measured", qty: 46 * (1 / 0.77 - 1) }, trimApplies: true, thrownOut: 3, otherLogged: 0,
  expected: 25 + 75 - 46 - 46 * (1 / 0.77 - 1) - 3, found: 30, dollars: 12, linked: true, untold: false,
  spread: 0.08, withinSpread: false, enough: { dish: "Mod: Chris's Way", per: 0.039 / 0.77, n: 143 },
  ...over,
})

const draw = (row: MissingRow, box: { label: string; per: number } | null = null) => {
  const { container } = render(<Breakdown row={row} from="Mon 30 Nov" to="Mon 7 Dec" unit={row.unit} box={box} />)
  // A line is its words and its amount, read apart.
  const lines = [...container.querySelectorAll("[data-flow-line]")].map((el) =>
    [...el.children].map((c) => (c.textContent ?? "").replace(/\s+/g, " ").trim()).filter(Boolean).join(" "))
  return { container, lines, text: (container.textContent ?? "").replace(/\s+/g, " ") }
}

describe("the item breakdown", () => {
  it("lines appear in arithmetic order with the owner's words", () => {
    const { lines, container } = draw(tomato(), { label: "cases", per: 25 })
    expect(lines.map((l) => l.replace(/\$?\d[\d.,]*|·/g, "").replace(/\s+/g, " ").trim())).toEqual([
      "Inventory of Mon Nov case",
      "+ Came in cases",
      "− Sold mostly Chris's Way",
      "− Cut off as trim %",
      "− Thrown out, logged",
      "= Should be there",
      "Found Mon Dec cases",
      "Short lb",
    ])
    expect(lines[0]).toBe("Inventory of Mon 30 Nov · 1 case 25")
    expect(lines[1]).toBe("+ Came in · 3 cases 75")
    expect(lines[2]).toBe("− Sold · mostly Chris's Way 46")
    expect(lines[3]).toBe("− Cut off as trim · 23% 14")
    expect(lines[5]).toBe("= Should be there 37")
    expect(lines[6]).toBe("Found Mon 7 Dec · 1.2 cases 30")
    expect(lines[7]).toBe("Short 7 lb · $12")
    // Each line carries its place in the sum, for the motion to hang its delay on.
    expect([...container.querySelectorAll("[data-flow-line]")].map((el) => el.getAttribute("data-i"))).toEqual(["0", "1", "2", "3", "4", "5", "6", "7"])
    // "Mod: " is a menu-system prefix, never said.
    expect(draw(tomato()).text).not.toContain("Mod:")
  })

  it("theft, sent back is a line only when something was logged as it", () => {
    expect(draw(tomato()).text).not.toContain("Theft, sent back")
    const { lines } = draw(tomato({ otherLogged: 2, expected: 35.26, found: 30 }))
    expect(lines[5]).toBe("− Theft, sent back 2")
    expect(lines[8]).toBe("Short 5 lb · $12")
  })

  it("draws one bar split sold, trim, logged and short, the short part dashed", () => {
    const { container } = draw(tomato())
    const parts = [...container.querySelectorAll("[data-flow-part]")]
    expect(parts.map((p) => p.getAttribute("data-flow-part"))).toEqual(["sold", "trim", "logged", "short"])
    const widths = parts.map((p) => parseFloat((p as HTMLElement).style.width))
    expect(widths.reduce((t, w) => t + w, 0)).toBeCloseTo(100, 0)
    expect(widths[0]).toBeCloseTo(65.7, 0)
    // The bar is read out as words.
    expect(container.querySelector("[role='img']")?.getAttribute("aria-label")).toMatch(/70 lb used: 46 sold, 14 cut off as trim, 3 thrown out or logged, 7 short/)
  })

  it("says what the short would have made, with the dish's own name", () => {
    expect(draw(tomato()).text).toContain("7 lb is enough for about 143 Chris's Way.")
  })

  it("trim measured, nothing sold → \"—\" and \"nothing sold\", never 0 lb", () => {
    const { lines } = draw(tomato({ sold: 0, trim: { state: "measured", qty: 0 }, expected: 97, found: 90, dollars: 11, enough: null }))
    expect(lines[3]).toBe("− Cut off as trim · nothing sold —")
    const unknown = draw(tomato({ sold: null, trim: { state: "measured", qty: null }, enough: null }))
    expect(unknown.lines[3]).toBe("− Cut off as trim · nothing sold —")
    expect(unknown.lines[2]).toBe("− Sold · no recipe uses it —")
  })

  it("unmeasured → \"Trim not measured\", no trim line value", () => {
    const { container, lines } = draw(tomato({ trim: { state: "not_measured" }, spread: null, withinSpread: null }))
    expect(lines[3]).toBe("− Trim not measured · none taken off")
    const trimLine = container.querySelectorAll("[data-flow-line]")[3]
    expect(trimLine.querySelector("dd")?.textContent ?? "").toBe("")
    expect([...container.querySelectorAll("[data-flow-part]")].map((p) => p.getAttribute("data-flow-part"))).not.toContain("trim")
  })

  it("short within spread → \"within what size alone can swing\"", () => {
    const within = draw(tomato({ spread: 0.12, withinSpread: true })).text
    expect(within).toContain("7 lb is 10% of what was used; within what size alone can swing (about 12%).")
    const beyond = draw(tomato()).text
    expect(beyond).toContain("7 lb is 10% of what was used; more than size alone can swing (about 8%).")
    // No spread measured: no sentence about it.
    expect(draw(tomato({ spread: null, withinSpread: null })).text).not.toMatch(/of what was used/)
  })

  it("more than expected is said, not negative short", () => {
    const { lines, text, container } = draw(tomato({ found: 40, dollars: -4.5, enough: null }))
    expect(lines[7]).toBe("More than expected 3 lb · $5")
    expect(text).not.toMatch(/Short/)
    expect(text).not.toMatch(/−\s?3 lb|-3|−\$|-\$/)
    expect([...container.querySelectorAll("[data-flow-part]")].map((p) => p.getAttribute("data-flow-part"))).not.toContain("short")
  })

  it("an item trim can't come off (syrup, cups, buns) has no trim line at all", () => {
    const { lines, text } = draw(tomato({ trim: { state: "not_measured" }, trimApplies: false, spread: null, withinSpread: null }))
    expect(lines.map((l) => l.split(" ")[1])).not.toContain("Trim")
    expect(text).not.toMatch(/trim/i)
    expect(lines).toHaveLength(7)
  })

  it("the lines shown add up: in, less what went out, is should be there; less found is short", () => {
    const nums = (lines: string[]) => lines.map((l) => {
      const m = l.match(/(\d[\d,]*(?:\.\d+)?)(?: lb| gal)?(?: · .*)?$/)
      return m ? Number(m[1].replace(/,/g, "")) : null
    })
    const check = (row: MissingRow) => {
      const { lines } = draw(row)
      const n = nums(lines)
      const [start, cameIn, sold] = n
      const outs = lines.slice(3, lines.findIndex((l) => l.startsWith("= "))).map((l, i) => (l.startsWith("−") ? n[3 + i] ?? 0 : 0))
      const should = n[lines.findIndex((l) => l.startsWith("= "))]!
      const found = n[lines.length - 2]!
      const short = n[lines.length - 1]!
      expect(+(start! + cameIn! - sold! - outs.reduce((t, x) => t + x, 0)).toFixed(1)).toBe(should)
      expect(+(should - found).toFixed(1)).toBe(short)
      cleanup()
    }
    check(tomato())
    check(tomato({ otherLogged: 2, expected: 35.26 }))
    // Small amounts: one decimal everywhere, and still adding up (syrup, in gallons).
    check(missingRow({
      ingredientId: "i_syr", name: "Sprite syrup", rawName: "syrup sprite", unit: "gal",
      start: 1.24, cameIn: 3, sold: 2.37, thrownOut: 0.18, expected: 1.24 + 3 - 2.37 - 0.18, found: 1.05, dollars: 28, linked: true, untold: false,
    }))
    const small = draw(missingRow({
      ingredientId: "i_syr", name: "Sprite syrup", rawName: "syrup sprite", unit: "gal",
      start: 1.24, cameIn: 3, sold: 2.37, thrownOut: 0.18, expected: 1.24 + 3 - 2.37 - 0.18, found: 1.05, dollars: 28, linked: true, untold: false,
    }))
    expect(small.lines).toEqual(["Inventory of Mon 30 Nov 1.2", "+ Came in 3", "− Sold 2.4", "− Thrown out, logged 0.2", "= Should be there 1.6", "Found Mon 7 Dec 1.1", "Short 0.5 gal · $28"])
  })

  it("an item with no price says so beside its short", () => {
    expect(draw(tomato({ dollars: null })).lines[7]).toBe("Short 7 lb · no price")
  })

  it("a row resting on an invoice not checked yet is tagged a rough figure", () => {
    expect(draw(tomato({ rough: true })).text).toContain("Rough figure")
    expect(draw(tomato()).text).not.toContain("Rough figure")
  })
})

describe("the one-item page", () => {
  it("shows the breakdown since the last inventory, its shelf amounts in the item's own box", () => {
    nav.path = "/dashboard/count/item/i_beef"
    nav.search = "store=s_hw"
    const stores = [{ id: "s_hw", name: "Hollywood", stage: "trading" }]
    const arrived = Object.assign(Promise.resolve(stores), { status: "fulfilled", value: stores }) as never
    const { container } = render(<StoreBarStores stores={arrived}><ItemClient sections={{ item: ready(fx.item("one")) }} /></StoreBarStores>)
    const since = container.querySelector("[aria-label='Since the last inventory']")!
    const lines = [...since.querySelectorAll("[data-flow-line]")].map((el) => [...el.children].map((c) => c.textContent).filter(Boolean).join(" "))
    expect(lines[0]).toBe("Inventory of Sat 21 Nov · 1 case 80")
    expect(lines.at(-2)).toBe("Found Fri 27 Nov · 0.9 cases 70")
    expect(lines.at(-1)).toBe("Short 18 lb · $63")
  })
})
