import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { describe, expect, it } from "vitest"
import { instantRevealScript } from "@/lib/streaming/instant-reveal"

const require = createRequire(import.meta.url)

describe("instantRevealScript", () => {
  it("the installed React still throttles reveals through $RT, and skips it when $RT is not a number", () => {
    const server = readFileSync(
      require.resolve("next/dist/compiled/react-dom/cjs/react-dom-server.node.production.js"),
      "utf8",
    )
    expect(server).toContain('"number"!==typeof $RT?requestAnimationFrame')
    expect(server).toContain("$RT=performance.now()")
  })

  it("pins $RT to undefined and ignores React's writes", () => {
    const win: Record<string, unknown> = {}
    new Function("window", instantRevealScript)(win)
    win.$RT = 123
    expect(typeof win.$RT).toBe("undefined")
  })

  it("is the first script in the root layout's <head>", () => {
    const layout = readFileSync("src/app/layout.tsx", "utf8")
    const head = layout.slice(layout.indexOf("<head>"), layout.indexOf("</head>"))
    expect(head.indexOf("instantRevealScript")).toBeGreaterThan(-1)
    expect(head.indexOf("instantRevealScript")).toBeLessThan(head.indexOf("themeNoFlashScript"))
  })
})
