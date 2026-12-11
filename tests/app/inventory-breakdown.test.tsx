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
import { cleanup, render, screen } from "@testing-library/react"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import postcss, { type AtRule, type Rule } from "postcss"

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
import { BoughtClient } from "@/app/dashboard/(counter)/count/bought/bought-client"
import { pairTotals } from "@/lib/counter/inventory-home"
import type { MissingRow } from "@/lib/counter/inventory-home"
import { HW, missingBoard, missingRow } from "./fixtures/inventory-home"
import { summaryView } from "./fixtures/summary-view"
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
    expect(draw(tomato()).text).toContain("7 lb is enough for about 143 Chris's Way orders.")
  })

  it("enough for: a menu item is said as orders of it, and a sliver of a plate says nothing", () => {
    expect(draw(tomato({ enough: { dish: "Smash Burger", per: 0.2, n: 35 } })).text).toContain("7 lb is enough for about 35 orders of Smash Burger.")
    expect(draw(tomato({ enough: { dish: "Smash Burger", per: 7, n: 1 } })).text).toContain("7 lb is enough for about 1 order of Smash Burger.")
    expect(draw(tomato({ enough: { dish: "mod: Chris's Way", per: 7, n: 1 } })).text).toContain("7 lb is enough for about 1 Chris's Way order.")
    // A count item says "each", so a dish named with a number does not run into the figure.
    expect(draw(tomato({ unit: "each", enough: { dish: "2 Slider Combo", per: 2, n: 867 } })).text).toContain("7 each is enough for about 867 orders of 2 Slider Combo.")
    expect(draw(tomato({ enough: { dish: "Smash Burger", per: 0.2, n: 0 } })).text).not.toContain("enough for")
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

/**
 * The breakdown plays its sum (DESIGN.md "Pictures and motion that explain"
 * 3): opened by a tap, its lines arrive in the order the sum is done, each bar
 * piece grows with its line, and the answer lands last with one wash. The
 * motion is CSS, so these read the sheet's rules and the attributes they key on.
 */
const CSS = postcss.parse(readFileSync(join(process.cwd(), "src/styles/counter-inventory-home.css"), "utf8"))
const ROOT = readFileSync(join(process.cwd(), "src/styles/counter.css"), "utf8")
const reducedOf = (r: Rule) => {
  for (let p: { type: string; parent?: unknown } | undefined = r.parent; p; p = p.parent as typeof p) {
    if (p.type === "atrule" && (p as AtRule).name === "media" && /prefers-reduced-motion\s*:\s*reduce/.test((p as AtRule).params)) return true
  }
  return false
}
/** The animation each selector starts, outside reduced motion: `{ animation, delay }`. */
function started(): Map<string, string> {
  const out = new Map<string, string>()
  CSS.walkRules((r) => {
    if (reducedOf(r)) return
    const anim = r.nodes.find((d) => d.type === "decl" && d.prop === "animation")
    if (!anim || anim.type !== "decl" || /^none\b/.test(anim.value)) return
    const delay = r.nodes.find((d) => d.type === "decl" && d.prop === "animation-delay")
    for (const sel of r.selector.split(",").map((x) => x.replace(/\s+/g, " ").trim())) out.set(sel, `${anim.value} | ${delay && delay.type === "decl" ? delay.value : ""}`)
  })
  return out
}

describe("the breakdown in motion", () => {
  it("each line's delay increases in arithmetic order", () => {
    const { container } = draw(tomato())
    const lines = [...container.querySelectorAll<HTMLElement>("[data-flow-line]")]
    // Every line is one step of the flow token later than the one above it.
    expect(lines.map((l) => l.style.getPropertyValue("--i"))).toEqual(lines.map((_, i) => String(i)))
    const step = (key: string) => lines.find((l) => l.dataset.flowLine === key)!.style.getPropertyValue("--i")
    // A bar piece grows with the line it stands for: sold with Sold, trim with trim, logged with Thrown out, short with the answer.
    const pieces = [...container.querySelectorAll<HTMLElement>("[data-flow-part]")]
    expect(pieces.map((p) => [p.dataset.flowPart, p.style.getPropertyValue("--i")])).toEqual([
      ["sold", step("sold")], ["trim", step("trim")], ["logged", step("thrown")], ["short", step("answer")],
    ])
    // The answer lands last, with one wash: only a Short answer wears it.
    expect(lines.at(-1)!.classList.contains("ih-wash")).toBe(true)
    expect(lines.slice(0, -1).some((l) => l.classList.contains("ih-wash"))).toBe(false)
    cleanup()
    const more = draw(tomato({ found: 40, dollars: -4.5, enough: null }))
    expect(more.container.querySelector(".ih-wash")).toBeNull()

    const rules = started()
    const delay = "calc(var(--i,0) * var(--ct-dur-inv-flow))"
    expect(rules.get(".ih-sheet[data-fresh] .ih-flow-line")).toMatch(new RegExp(`^ih-rise .* \\| ${delay.replace(/[()*]/g, "\\$&")}$`))
    expect(rules.get(".ih-sheet[data-fresh] .ih-flow-bar__track i")).toMatch(new RegExp(`^ih-grow-x .* \\| ${delay.replace(/[()*]/g, "\\$&")}$`))
    expect(rules.get(".ih-sheet[data-fresh] .ih-wash::before")).toMatch(/^ih-wash /)
    // Only when a tap opened it: every rule that moves the breakdown is under a sheet marked fresh by its opener.
    const flow = [...rules.keys()].filter((sel) => /ih-flow|ih-wash/.test(sel))
    expect(flow.length).toBe(3)
    expect(flow.every((sel) => sel.startsWith(".ih-sheet[data-fresh] "))).toBe(true)
    expect(ROOT).toMatch(/--ct-dur-inv-flow:\s*90ms/)
  })

  it("reduced motion: no delays, no wash", () => {
    // The step goes to 0 with the other tokens, so no line waits…
    const zero = /@media \(prefers-reduced-motion: reduce\)\s*\{\s*:root\s*\{([^}]*)\}/.exec(ROOT)![1]
    expect(zero).toMatch(/--ct-dur-inv-flow: 0ms/)
    // …and every breakdown animation, the wash with them, is switched off by name.
    const stopped = new Set<string>()
    CSS.walkRules((r) => {
      if (!reducedOf(r)) return
      if (r.nodes.some((d) => d.type === "decl" && d.prop === "animation" && /^none\b/.test(d.value))) {
        for (const sel of r.selector.split(",")) stopped.add(sel.replace(/\s+/g, " ").trim())
      }
    })
    for (const sel of [".ih-sheet[data-fresh] .ih-flow-line", ".ih-sheet[data-fresh] .ih-flow-bar__track i", ".ih-sheet[data-fresh] .ih-wash::before"]) {
      expect(stopped, sel).toContain(sel)
    }
    // At rest the wash is not there: it only shows while it plays.
    let rest = ""
    CSS.walkRules((r) => {
      if (r.selector.replace(/\s+/g, " ").trim() === ".ih-wash::before" && !reducedOf(r)) rest = r.toString()
    })
    expect(rest).toMatch(/opacity:0/)
    expect(rest).toMatch(/var\(--ct-warn-wash\)/)
  })
})

describe("the Bought vs sold item sheet", () => {
  const stores = [{ id: "s_gl", name: "Glendale", stage: "trading" }, { id: "s_vn", name: "Van Nuys", stage: "trading" }, { id: HW, name: "Hollywood", stage: "trading" }]
  const arrived = Object.assign(Promise.resolve(stores), { status: "fulfilled", value: stores }) as never
  const open = (search: string, board = missingBoard()) => {
    nav.path = "/dashboard/count/bought"
    nav.search = search
    render(<StoreBarStores stores={arrived}><BoughtClient sections={{ bought: ready(summaryView({ weeks: 4, unchecked: true })), missing: ready(board) }} /></StoreBarStores>)
    return screen.getByRole("dialog")
  }
  /** The fixture board with Hollywood's pair carrying a row for the sheet's item, ground beef (`i0`). */
  const withBeef = () => {
    const board = missingBoard()
    const hw = board.stores.find((s) => s.id === HW)!
    const rows = [...hw.pair!.rows, missingRow({ ingredientId: "i0", name: "Ground beef", rawName: "ground beef", unit: "each", start: 80, cameIn: 400, sold: 380, thrownOut: 2, expected: 98, found: 90, dollars: 24, linked: true, untold: false })]
    hw.pair = { ...hw.pair!, rows, ...pairTotals(rows) }
    return board
  }

  it("shows the breakdown under the week bars when the store viewed has a Not accounted for row for it", () => {
    const sheet = open(`item=i0&store=${HW}`, withBeef())
    const lines = [...sheet.querySelectorAll("[data-flow-line]")].map((el) => [...el.children].map((c) => c.textContent).filter(Boolean).join(" "))
    expect(lines[0]).toMatch(/^Inventory of Fri 27 Nov/)
    expect(lines.at(-2)).toMatch(/^Found Mon 7 Dec/)
    expect(lines.at(-1)).toBe("Short 8 · $24")
    // Under the bars, before the sheet's notes.
    const flow = sheet.querySelector(".ih-flow")!
    const bars = sheet.querySelector(".ih-cols")!
    expect(bars.compareDocumentPosition(flow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(sheet.textContent).not.toContain("needs two finished inventories")
  })

  /**
   * House sauce: the recipes count it in oz, and it comes in cases of 4 × 64 oz
   * bags, so Bought vs sold's box is "cases" of 256 oz. Not accounted for says
   * it in lb, so on the sheet a case holds 16 lb. Without a sized box, the box
   * is the bare recipe unit (oz), and the lb rows must not be labelled with it.
   */
  const sauce = (box: { label: string; per: number }) => {
    const view = summaryView({ weeks: 4, unchecked: true })
    for (const sc of [view.company, ...view.stores]) sc.rows = sc.rows.map((r) => (r.ingredientId === "i3" ? { ...r, unit: "oz", box } : r))
    const board = missingBoard()
    const hw = board.stores.find((x) => x.id === HW)!
    const rows = [...hw.pair!.rows, missingRow({ ingredientId: "i3", name: "House sauce", rawName: "house sauce", unit: "lb", start: 32, cameIn: 64, sold: 48, thrownOut: 0, expected: 48, found: 16, dollars: 30, linked: true, untold: false })]
    hw.pair = { ...hw.pair!, rows, ...pairTotals(rows) }
    return (search: string) => {
      cleanup()
      nav.path = "/dashboard/count/bought"
      nav.search = search
      render(<StoreBarStores stores={arrived}><BoughtClient sections={{ bought: ready(view), missing: ready(board) }} /></StoreBarStores>)
      const sheet = screen.getByRole("dialog")
      const lines = [...sheet.querySelectorAll("[data-flow-line]")].map((el) => [...el.children].map((c) => c.textContent).filter(Boolean).join(" "))
      return { sheet, lines, text: (sheet.textContent ?? "").replace(/\s+/g, " ") }
    }
  }

  it("an item the recipes count in oz: its cases are said in lb, 16 lb to a 256 oz case", () => {
    const open = sauce({ label: "cases", per: 256 })
    const { lines } = open(`item=i3&store=${HW}`)
    expect(lines[0]).toBe("Inventory of Fri 27 Nov · 2 cases 32")
    expect(lines[1]).toBe("+ Came in · 4 cases 64")
    expect(lines.at(-2)).toBe("Found Mon 7 Dec · 1 case 16")
    expect(lines.at(-1)).toBe("Short 32 lb · $30")
    // The found sentence (every store, All picked) uses the same box.
    expect(open("item=i3").text).toContain("Hollywood's inventory on Mon 7 Dec found 1 case, 2 cases fewer than expected.")
  })

  it("an oz item with no sized box is said in lb, never labelled oz", () => {
    const open = sauce({ label: "oz", per: 1 })
    const { sheet, lines } = open(`item=i3&store=${HW}`)
    expect(lines[0]).toBe("Inventory of Fri 27 Nov 32")
    expect(lines.at(-2)).toBe("Found Mon 7 Dec 16")
    expect(lines.at(-1)).toBe("Short 32 lb · $30")
    expect(sheet.querySelector(".ih-flow")!.textContent).not.toMatch(/\boz\b/)
    const all = open("item=i3").text
    expect(all).toContain("Hollywood's inventory on Mon 7 Dec found 16 lb, 32 lb fewer than expected.")
    expect(all).not.toMatch(/found [\d.,]+ oz/)
  })

  it("says in words that the breakdown needs two inventories when the store viewed has not had two", () => {
    const sheet = open("item=i0&store=s_gl", withBeef())
    expect(sheet.querySelector("[data-flow-line]")).toBeNull()
    expect(sheet.textContent).toContain("Glendale needs two finished inventories before this item's breakdown can be drawn.")
  })
})
