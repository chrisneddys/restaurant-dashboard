import { describe, it, expect } from "vitest"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { parse, wcagContrast } from "culori"

/**
 * The CNE AI tokens (`--ct-ai*`, the delimited block in counter.css): the
 * phone bar's key and ring and the send button's fill. Each is a light-dark()
 * pair, and every place text meets them reads in both themes.
 */
const CSS = readFileSync(join(process.cwd(), "src/styles/counter.css"), "utf8")

function token(name: string, theme: "light" | "dark") {
  const m = new RegExp(`^\\s*${name}:\\s*light-dark\\((oklch\\([^)]*\\)),\\s*(oklch\\([^)]*\\))\\);`, "m").exec(CSS)
  if (!m) throw new Error(`${name} is not a light-dark() oklch pair`)
  const c = parse(theme === "light" ? m[1] : m[2])
  if (!c) throw new Error(`${name} does not parse`)
  return c
}

describe.each(["light", "dark"] as const)("CNE AI tokens — %s", (theme) => {
  it("text on the yellow fill clears 4.5:1 (the send button's arrow)", () => {
    expect(wcagContrast(token("--ct-on-ai", theme), token("--ct-ai", theme))).toBeGreaterThanOrEqual(4.5)
    expect(wcagContrast(token("--ct-on-ai", theme), token("--ct-ai-hi", theme))).toBeGreaterThanOrEqual(4.5)
  })

  it("yellow-family text clears 4.5:1 on the page and on a panel", () => {
    for (const ground of ["--ct-paper", "--ct-surface"]) {
      expect(wcagContrast(token("--ct-ai-ink", theme), token(ground, theme)), ground).toBeGreaterThanOrEqual(4.5)
    }
  })

  it("the ring is translucent, so it reads as a halo and not a second border", () => {
    const ring = token("--ct-ai-ring", theme)
    expect(ring.alpha).toBeGreaterThan(0)
    expect(ring.alpha).toBeLessThan(0.3)
  })
})

describe("CNE AI motion", () => {
  it("times its loops with --ct-dur tokens that reduced motion zeroes", () => {
    const reduced = /prefers-reduced-motion: reduce\)\s*\{\s*:root\s*\{([^}]*)\}/.exec(CSS)?.[1] ?? ""
    for (const d of ["--ct-dur-ai-ring", "--ct-dur-ai-hop", "--ct-dur-ai-talk", "--ct-dur-ai-breathe"]) {
      expect(CSS).toMatch(new RegExp(`^\\s*${d}:\\s*\\d+ms;`, "m"))
      expect(reduced).toContain(`${d}: 0ms`)
    }
  })
})

describe("the phone bar and the mark move by transform and opacity only", () => {
  const SHEET = readFileSync(join(process.cwd(), "src/styles/counter-components.css"), "utf8")
  const start = SHEET.indexOf("THE PHONE'S BOTTOM BAR — THE FLOATING PILL AND ASK MODE")
  const end = SHEET.indexOf("A COUNTER PHONE PAGE IS THE SCREEN")
  const block = SHEET.slice(start, end).replace(/\/\*[\s\S]*?\*\//g, "")

  it("is found", () => {
    expect(start).toBeGreaterThan(0)
    expect(end).toBeGreaterThan(start)
  })

  it("transitions no size, spacing or position box property", () => {
    for (const t of block.matchAll(/transition:([^;}]*)/g)) {
      expect(t[1]).not.toMatch(/\b(?:width|height|padding|margin|left|right|top|bottom|box-shadow|border-color)\b/)
    }
  })

  it("animates only transform and opacity in its keyframes", () => {
    for (const k of block.matchAll(/@keyframes [\w-]+\s*\{((?:[^{}]*\{[^}]*\})*)\s*\}/g)) {
      for (const d of k[1].matchAll(/([\w-]+)\s*:/g)) expect(["transform", "opacity"]).toContain(d[1])
    }
  })

  it("starts its endless loops only under prefers-reduced-motion: no-preference", () => {
    const outside = block.replace(/@media \(prefers-reduced-motion: no-preference\)\s*\{(?:[^{}]*\{[^}]*\})*\s*\}/g, "")
    expect(outside).not.toMatch(/animation\s*:/)
  })

  it("keeps clear of the iOS home indicator", () => {
    expect(block).toMatch(/bottom:\s*max\(16px,\s*env\(safe-area-inset-bottom/)
  })
})
