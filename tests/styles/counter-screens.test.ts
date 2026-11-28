import { describe, it, expect } from "vitest"
import { readFileSync } from "node:fs"
import { join } from "node:path"

/**
 * The Screens page (`src/styles/counter-screens.css`) is one client on desk
 * and phone, and on a phone it broke in ways no gate could see: a long picture
 * file name made the TV panel wider than the screen, an iPhone zoomed in on
 * every field, buttons were too small for a thumb, the "picked" bar scrolled
 * away, and Close dropped under the TV's name. The fix was CSS only, so
 * nothing but this file would notice it being undone. Each case names the
 * failure and asserts the one property that prevents it, not the spacing
 * around it.
 */
const CSS = readFileSync(join(process.cwd(), "src/styles/counter-screens.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "")

const squash = (s: string) => s.replace(/\s+/g, " ").trim()

/** The `prelude { body }` blocks at the top level of `css`, found by matching braces. */
function blocks(css: string): { prelude: string; body: string }[] {
  const out: { prelude: string; body: string }[] = []
  let depth = 0
  let from = 0
  let open = 0
  for (let i = 0; i < css.length; i++) {
    if (css[i] === "{" && depth++ === 0) open = i
    else if (css[i] === "}" && --depth === 0) {
      out.push({ prelude: squash(css.slice(from, open)), body: css.slice(open + 1, i) })
      from = i + 1
    }
  }
  return out
}

/** Everything inside every block of one at-rule, e.g. `@media (max-width: 760px)`. */
function inside(atRule: string): string {
  const found = blocks(CSS).filter((b) => b.prelude === atRule)
  expect(found.length, `${atRule} is in the sheet`).toBeGreaterThan(0)
  return found.map((b) => b.body).join("\n")
}

/** What `selector` declares in `css` (alone or in a comma list); a later rule wins. */
function decls(css: string, selector: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const { prelude, body } of blocks(css)) {
    if (prelude.startsWith("@")) continue
    if (!prelude.split(/,(?![^()]*\))/).map(squash).includes(selector)) continue
    for (const d of body.split(";")) {
      const at = d.indexOf(":")
      if (at > 0) out[squash(d.slice(0, at))] = squash(d.slice(at + 1))
    }
  }
  return out
}

const px = (v: string | undefined) => (v && /^[\d.]+px$/.test(v) ? parseFloat(v) : NaN)
const TOUCH = "@media (pointer: coarse), (max-width: 760px)"
const PHONE = "@media (max-width: 760px)"
const FIELDS = [".sc-field input", ".sc-field select", ".sc-secs input", ".sc-clock input"]

describe("Screens on a phone", () => {
  it("a long picture file name cannot make the TV panel, the hours box or the note bar wider than the phone", () => {
    // A grid with no columns set sizes its one column by the longest unbroken word in it.
    for (const sel of [".sc-dlg__in", ".sc-time", ".sc-note"]) {
      expect(decls(CSS, sel).display, sel).toBe("grid")
      expect(decls(CSS, sel)["grid-template-columns"], sel).toBe("minmax(0, 1fr)")
    }
  })

  it("a long file name in the note bar breaks onto the next line instead of running off the side", () => {
    expect(decls(CSS, ".sc-note__in > span")["overflow-wrap"]).toBe("anywhere")
  })

  it("an iPhone does not zoom in when a field is tapped: field type is at least 16px on touch", () => {
    for (const sel of FIELDS) expect(px(decls(inside(TOUCH), sel)["font-size"]), sel).toBeGreaterThanOrEqual(16)
  })

  it("chips, the note's button and the fields are at least 44px tall to press on touch", () => {
    for (const sel of [".sc-chip", ".sc-note__in button", ...FIELDS]) {
      expect(px(decls(inside(TOUCH), sel)["min-height"]), sel).toBeGreaterThanOrEqual(44)
    }
  })

  it("an icon button is at least 44px each way on touch", () => {
    const icon = decls(inside(TOUCH), ".sc-icon")
    expect(px(icon.width)).toBeGreaterThanOrEqual(44)
    expect(px(icon.height)).toBeGreaterThanOrEqual(44)
  })

  it("the bar for a picked picture stays on screen on a phone: fixed above the tab bar, because sticky never holds in the phone shell", () => {
    expect(decls(CSS, ".sc-pick").position).toBe("sticky")
    const pick = decls(inside(PHONE), ".sc-pick")
    expect(pick.position).toBe("fixed")
    expect(pick.bottom, "it is pinned from the bottom").toBeTruthy()
    expect(pick.top, "and let go of the desk's top offset").toBe("auto")
  })

  it("the last TV is not hidden under that bar: the page leaves room below itself while it shows", () => {
    expect(px(decls(inside(PHONE), ".sc:has(.sc-pick)")["padding-bottom"])).toBeGreaterThan(0)
  })

  it("Close stays beside the TV's name instead of dropping under it, and a long name wraps", () => {
    expect(decls(CSS, ".sc-dlg__h")["flex-wrap"]).toBe("nowrap")
    const h1 = decls(CSS, ".sc-dlg__h h1")
    expect(h1["min-width"]).toBe("0")
    expect(h1["overflow-wrap"]).toBe("anywhere")
  })

  it("in a narrow panel the list of pictures is one column that can shrink to the panel", () => {
    expect(decls(CSS, ".sc-dlg__in").container).toMatch(/^scd\s*\//)
    expect(decls(inside("@container scd (max-width: 460px)"), ".sc-slides")["grid-template-columns"]).toBe("minmax(0, 1fr)")
  })
})
