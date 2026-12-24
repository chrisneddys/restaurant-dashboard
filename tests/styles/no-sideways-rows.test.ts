import { readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import postcss from "postcss"
import { describe, expect, it } from "vitest"

/*
 * Nothing on a phone may need a swipe to the side (owner, 2026-12-23). Rows of
 * tabs, chips and cards wrap or stack; a new sideways scroller in the
 * stylesheets fails here until it is one of the few below, each of which holds
 * something that is drawn differently on a phone, or a developer-only command.
 */
const DIR = path.join(process.cwd(), "src/styles")

const ALLOWED = new Set([
  ".cu-cat__frame--desk", // component catalogue, desk frame
  ".mi-wrap", // desk table; the phone draws cards
  ".agb-cols", // tablet board; stacked at phone width
  ".agb-body pre", // code in an agent's ticket
  ".ck-matrix", // desk grid of stores
  ".ck-hist", // desk history grid
  ".ck-tablewrap", // desk table
  ".tblscroll", // desk table; the phone draws cards
  ".rail", // desk sidebar on a narrow window
  ".dv-cmd code", // developer command line
  ".ckg-car", // the crew how-to's step cards: arrows and dots reach every one without a swipe
])

function sidewaysScrollers(): string[] {
  const found: string[] = []
  for (const file of readdirSync(DIR).filter((f) => f.endsWith(".css"))) {
    postcss.parse(readFileSync(path.join(DIR, file), "utf8")).walkDecls(/^overflow(-x)?$/, (decl) => {
      const x = decl.value.split(/\s+/)[0]
      if (decl.prop === "overflow" && decl.value.split(/\s+/).length < 2) return
      if (x !== "auto" && x !== "scroll") return
      const rule = decl.parent
      if (rule?.type === "rule") found.push(...(rule as postcss.Rule).selectors)
    })
  }
  return found
}

describe("sideways scrolling", () => {
  it("is not used by any row outside the short list", () => {
    expect(sidewaysScrollers().filter((s) => !ALLOWED.has(s))).toEqual([])
  })

  it("keeps a chat answer inside the screen however long a name is", () => {
    const css = readFileSync(path.join(DIR, "counter-components.css"), "utf8")
    const answer = css.match(/^\.ath-ans \{([^}]*)\}/m)?.[1] ?? ""
    expect(answer).toContain("minmax(0, 1fr)")
    expect(answer).toContain("overflow-wrap: anywhere")
  })
})
