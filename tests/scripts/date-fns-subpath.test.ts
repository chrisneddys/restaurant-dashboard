import { describe, expect, it } from "vitest"
import { readdirSync, readFileSync } from "node:fs"
import path from "node:path"

/**
 * `import { format } from "date-fns"` loads all of date-fns: about 630 ms,
 * paid again by every test file whose imports reach it (150 of 556 when this
 * was measured, 2026-12-11, about a third of the whole run). The per-function
 * subpath (`date-fns/format`) costs about 57 ms. The production bundle is the
 * same either way (`optimizePackageImports` in next.config.ts), so nothing but
 * this test would notice the index coming back. See docs/ci-speed.md.
 */
const ROOT = path.resolve(import.meta.dirname, "../..")
const INDEX_IMPORT = /from\s+["']date-fns["']|import\(\s*["']date-fns["']\s*\)|require\(\s*["']date-fns["']\s*\)/

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return entry.name === "generated" ? [] : sourceFiles(full)
    return /\.(ts|tsx|mts)$/.test(entry.name) ? [full] : []
  })
}

describe("date-fns imports", () => {
  it("name one function's subpath, never the package index", () => {
    const self = path.resolve(import.meta.filename)
    const offenders = ["src", "tests", "scripts"]
      .flatMap((dir) => sourceFiles(path.join(ROOT, dir)))
      .filter((file) => file !== self && INDEX_IMPORT.test(readFileSync(file, "utf8")))
      .map((file) => path.relative(ROOT, file))
    expect(offenders).toEqual([])
  })
})
