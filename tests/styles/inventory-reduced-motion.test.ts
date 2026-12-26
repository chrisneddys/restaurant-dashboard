// Reduced motion stops every animation on Inventory's screens.
//
// The tokens in counter.css go to 0 under `prefers-reduced-motion`, and the
// sheet also turns each animation off outright. The second half only works
// when the selector that turns it off is at least as specific as the one that
// starts it and comes after it: on 2026-12-07 `.ih-sheet[data-fresh] .ih-cols i`
// (the item sheet's week bars) out-specified `[data-fresh] :is(… .ih-cols i …)`,
// and `dialog.ih-dialog` out-specified `.ih-dialog`. So: every selector that
// starts an animation must be named, written the same, in a reduced-motion
// `animation:none` rule placed after it, and every timing must be a token.
import { describe, expect, it } from "vitest"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import postcss, { type AtRule, type Rule } from "postcss"

const SHEETS = ["counter-inventory-home", "counter-inv", "counter-inv-week"].map((n) => `src/styles/${n}.css`)

/** Top-level comma split, so `:is(a,b)` stays whole. */
function splitTop(sel: string): string[] {
  const out: string[] = []
  let depth = 0
  let cur = ""
  for (const ch of sel) {
    if (ch === "(") depth++
    if (ch === ")") depth--
    if (ch === "," && depth === 0) {
      out.push(cur)
      cur = ""
    } else cur += ch
  }
  out.push(cur)
  return out.map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean)
}

/** `[data-fresh] :is(.a i,.b i)` → `[data-fresh] .a i`, `[data-fresh] .b i`. */
function expand(sel: string): string[] {
  const m = /^(.*?):is\((.*)\)(.*)$/.exec(sel)
  if (!m || m[1].endsWith(":where(")) return [sel]
  return splitTop(m[2]).flatMap((inner) => expand(`${m[1]}${inner}${m[3]}`.replace(/\s+/g, " ").trim()))
}

const inReduced = (r: Rule) => {
  for (let p: { type: string; parent?: unknown } | undefined = r.parent; p; p = p.parent as typeof p) {
    if (p.type === "atrule" && (p as AtRule).name === "media" && /prefers-reduced-motion\s*:\s*reduce/.test((p as AtRule).params)) return true
  }
  return false
}

describe.each(SHEETS)("%s under reduced motion", (file) => {
  const root = postcss.parse(readFileSync(join(process.cwd(), file), "utf8"))
  const animated: Array<{ sel: string; at: number }> = []
  const stopped = new Map<string, number>()
  root.walkRules((r) => {
    const anim = r.nodes.filter((d) => d.type === "decl" && /^animation(-name)?$/.test(d.prop))
    if (anim.length === 0) return
    const none = anim.every((d) => d.type === "decl" && /^none\b/.test(d.value.trim()))
    const at = r.source?.start?.offset ?? 0
    for (const sel of splitTop(r.selector).flatMap(expand)) {
      if (inReduced(r) && none) stopped.set(sel, Math.max(stopped.get(sel) ?? -1, at))
      else if (!none) animated.push({ sel, at })
    }
  })

  it("has animations to check (the walk found them)", () => {
    expect(animated.length).toBeGreaterThan(1)
  })

  it("names every animated selector, written the same, in a later reduced-motion animation:none", () => {
    const escaped = animated.filter((a) => !((stopped.get(a.sel) ?? -1) > a.at)).map((a) => a.sel)
    expect(escaped).toEqual([])
  })

  it("times every animation and transition with a --ct-dur token, which reduced motion sets to 0", () => {
    const raw: string[] = []
    root.walkDecls(/^(animation|animation-duration|animation-delay|transition|transition-duration)$/, (d) => {
      if (/^none\b/.test(d.value)) return
      const literal = d.value.replace(/var\([^)]*\)/g, "").match(/(?<![\w-])\d*\.?\d+m?s\b/g)
      if (literal) raw.push(`${(d.parent as Rule).selector} { ${d.prop}: ${d.value} }`)
    })
    expect(raw).toEqual([])
  })
})
