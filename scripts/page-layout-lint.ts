/**
 * Page layout rules (DESIGN.md "Page layout"), as a build failure.
 *
 * Why this exists: on 2026-11-20 the Labor rebuild (PR #228) shipped as one
 * long scroll on desk and phone, and an audit found the same shape on ~40
 * other pages. Every "Made Plain" rebuild had kept the whole old page inside
 * one "Every figure, as before" fold, so opening it gave the long scroll back,
 * and pages without a plain top stacked 6 to 9 sections with no tabs. The
 * rules lived in prose and project notes; nothing failed. Now something does.
 *
 * Two rules, over every `.tsx` under the two `(counter)` route groups except
 * `layout.tsx`/`loading.tsx`/`error.tsx`/`not-found.tsx` (those render no
 * sections). A `page.tsx` is checked like any client file: most hand their
 * sections to a client, but one that renders them itself gets no pass.
 *
 *   - `page-too-long` — a file that renders more than MAX_OPEN_BLOCKS
 *     `<Section>`/`<Card>` blocks outside any `<Fold>` and has no shared
 *     `<Tabs>`. Past the answer and a few blocks, a page splits into tabs.
 *   - `fold-holds-a-page` — a `<Fold>` that wraps more than MAX_FOLD_BLOCKS
 *     `<Section>`/`<Card>` blocks. A fold holds ONE thing (the method, the
 *     full statement), never the rest of the page.
 *
 * One more, for the owner-approved alternative to tabs (2026-12-07, DESIGN.md
 * "Page layout", "Home list"): a section's first screen may be a `<HomeList>`
 * of `<HomeLine>`s, each carrying its own answer and opening one screen.
 *
 *   - `home-list-too-long` — a `<HomeList>` holding more than MAX_HOME_LINES.
 *     What it holds is counted two ways and the larger is taken: its
 *     `<HomeLine>`s (a `<HomeLine loading />` is a line's placeholder, not a
 *     line) and its `<Section>`/`<Card>` blocks, since a streamed line is a
 *     block around a line. So nine sections inside a list are nine, not none.
 *   - `home-list-not-written-out` — a `.map(` inside a `<HomeList>`. A list
 *     of unknown length cannot be held to five; its lines are written out.
 *
 *   Blocks outside the list still count toward `page-too-long`, and each
 *   line's own screen is checked like any file.
 *
 * Regex over comment-stripped source (the same string-aware stripper as
 * counter-lint, so `accept="image/*"` is not read as a comment), not an
 * AST, like the rest of `npm run tokens`. Known holes, written down so nobody mistakes them for
 * coverage: a block rendered by a child component in another file is counted
 * in THAT file, not the page (so a page can hide length by splitting files —
 * the written rule still applies); a `.map()` that renders N sections counts
 * as one; a file with any `<Tabs>` is trusted to have put its blocks under
 * them. Uncapped lists ("Show all") are a written rule only — no regex for
 * them was reliable enough to fail a build on.
 *
 * KNOWN is a ratchet, the same idea as `lint:hooks --max-warnings`: the files
 * that broke these rules when they were introduced, each to be fixed with its
 * area's Made Plain rebuild. A listed file that no longer breaks the rule is
 * itself a violation (`page-layout-known-stale`) until its entry is deleted,
 * so the list can only shrink. Never add to it — fix the page instead.
 */
import { readFileSync, readdirSync, statSync } from "node:fs"
import { join, relative, sep } from "node:path"
import { stripComments } from "./strip-comments"

export const MAX_OPEN_BLOCKS = 5
export const MAX_FOLD_BLOCKS = 2
export const MAX_HOME_LINES = 5

export interface LayoutViolation {
  file: string
  line: number
  rule: string
  text: string
}

/** Fold opens, fold closes and blocks, matched in source order on a line. */
const TAG = /<Fold\b|<\/Fold>|<HomeList\b|<\/HomeList>|<HomeLine\b|<(?:Section|Card)\b/g
const TABS = /<(Page)?Tabs\b/
const SKIP_FILE = /[/\\](layout|loading|error|not-found)\.tsx$/

/**
 * Counts blocks open vs inside folds, and each fold's own block count.
 * Exported for the test.
 */
export function measureLayout(source: string): {
  openBlocks: number
  hasTabs: boolean
  firstBlockLine: number
  folds: Array<{ line: number; blocks: number }>
  /** One entry per `<HomeList>`: where it opens, its lines, the blocks inside it, and whether it maps over a list. */
  homeLists: Array<{ line: number; lines: number; blocks: number; mapped: boolean }>
} {
  const lines = stripComments(source).split("\n")
  let depth = 0
  let openBlocks = 0
  let firstBlockLine = 0
  const folds: Array<{ line: number; blocks: number }> = []
  const stack: Array<{ line: number; blocks: number }> = []
  let mapPending = false
  const homeLists: Array<{ line: number; lines: number; blocks: number; mapped: boolean }> = []
  let home: { line: number; lines: number; blocks: number; mapped: boolean } | null = null
  lines.forEach((text, i) => {
    // Checked before the line's tags, so a list opened and mapped on one line is seen; a
    // `.map(` on the line that closes the list is after it only if it follows `</HomeList>`.
    const opensAt = text.indexOf("<HomeList")
    const closesAt = text.indexOf("</HomeList>")
    const mapAt = text.search(/\.map\s*\(/)
    if (mapAt >= 0 && (home ? closesAt < 0 || mapAt < closesAt : opensAt >= 0 && mapAt > opensAt)) {
      if (home) home.mapped = true
      else mapPending = true
    }
    // Tags are taken in source order, so `<Fold summary="x"><Card /></Fold><Card />`
    // counts one block in the fold and one open.
    for (const found of text.matchAll(TAG)) {
      const tag = found[0]
      if (tag === "<HomeList") {
        home = { line: i + 1, lines: 0, blocks: 0, mapped: mapPending }
        mapPending = false
        homeLists.push(home)
      } else if (tag === "</HomeList>") {
        home = null
      } else if (tag.startsWith("<HomeLine")) {
        // Only inside a list, and not a line's own loading placeholder.
        if (home && !/\bloading\b/.test(text.slice(found.index).split("/>")[0])) home.lines++
      } else if (home && tag !== "<Fold" && tag !== "</Fold>") {
        // A block inside a home list is one of its lines (or wraps one): counted against the list, not the page.
        home.blocks++
      } else if (tag === "<Fold") {
        depth++
        stack.push({ line: i + 1, blocks: 0 })
      } else if (tag === "</Fold>") {
        if (depth > 0) {
          depth--
          folds.push(stack.pop()!)
        }
      } else if (depth > 0) {
        for (const f of stack) f.blocks++
      } else {
        openBlocks++
        if (!firstBlockLine) firstBlockLine = i + 1
      }
    }
  })
  return { openBlocks, hasTabs: lines.some((l) => TABS.test(l)), firstBlockLine, folds, homeLists }
}

export function checkSource(file: string, source: string): LayoutViolation[] {
  const out: LayoutViolation[] = []
  const m = measureLayout(source)
  if (!m.hasTabs && m.openBlocks > MAX_OPEN_BLOCKS) {
    out.push({
      file,
      line: m.firstBlockLine,
      rule: "page-too-long",
      text: `${m.openBlocks} sections stacked with no <Tabs> (max ${MAX_OPEN_BLOCKS}). Split into tabs — DESIGN.md "Page layout".`,
    })
  }
  for (const h of m.homeLists) {
    const held = Math.max(h.lines, h.blocks)
    if (held > MAX_HOME_LINES) {
      out.push({
        file,
        line: h.line,
        rule: "home-list-too-long",
        text: `<HomeList> holds ${held} lines (max ${MAX_HOME_LINES}). A home list is a short list of answers — DESIGN.md "Page layout", "Home list".`,
      })
    }
    if (h.mapped) {
      out.push({
        file,
        line: h.line,
        rule: "home-list-not-written-out",
        text: `<HomeList> maps over a list, so its length cannot be checked. Write its lines out (max ${MAX_HOME_LINES}) — DESIGN.md "Page layout", "Home list".`,
      })
    }
  }
  for (const f of m.folds) {
    if (f.blocks > MAX_FOLD_BLOCKS) {
      out.push({
        file,
        line: f.line,
        rule: "fold-holds-a-page",
        text: `<Fold> wraps ${f.blocks} sections (max ${MAX_FOLD_BLOCKS}). Give them tabs; a fold holds one thing — DESIGN.md "Page layout".`,
      })
    }
  }
  return out
}

/**
 * Files that broke the rules on 2026-11-20 (main dbf6e48), repo-relative.
 * Fix each with its area's rebuild, then DELETE its line. Never add one.
 */
export const KNOWN: string[] = [
  "src/app/(mobile)/m/(counter)/labor/[storeId]/counter-phone-store-labor-client.tsx",
  "src/app/(mobile)/m/(counter)/labor/counter-phone-labor-client.tsx",
  "src/app/dashboard/(counter)/invoices/counter-invoices-client.tsx",
  "src/app/dashboard/(counter)/labor/[storeId]/counter-store-labor-client.tsx",
  "src/app/dashboard/(counter)/labor/counter-labor-client.tsx",
  "src/app/dashboard/(counter)/stores/[id]/counter-store-file-client.tsx",
]

function walk(dir: string): string[] {
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return []
  }
  return entries.flatMap((name) => {
    const p = join(dir, name)
    return statSync(p).isDirectory() ? walk(p) : [p]
  })
}

export function findPageLayoutViolations(
  routeGroupRoots: string[],
  known: string[] = KNOWN,
): LayoutViolation[] {
  const out: LayoutViolation[] = []
  const seen = new Set<string>()
  for (const root of routeGroupRoots) {
    for (const abs of walk(root)) {
      if (!abs.endsWith(".tsx") || SKIP_FILE.test(abs)) continue
      const file = relative(process.cwd(), abs).split(sep).join("/")
      const found = checkSource(file, readFileSync(abs, "utf8"))
      if (known.includes(file)) {
        seen.add(file)
        if (found.length === 0) {
          out.push({
            file,
            line: 1,
            rule: "page-layout-known-stale",
            text: "This file now follows the page layout rules. Delete its line from KNOWN in scripts/page-layout-lint.ts.",
          })
        }
        continue
      }
      out.push(...found)
    }
  }
  // A listed file that was deleted or moved is stale too.
  const rootsRel = routeGroupRoots.map((r) => relative(process.cwd(), r).split(sep).join("/") + "/")
  for (const file of known) {
    if (seen.has(file) || !rootsRel.some((r) => file.startsWith(r))) continue
    out.push({
      file,
      line: 1,
      rule: "page-layout-known-stale",
      text: "Listed in KNOWN but no longer exists. Delete its line from KNOWN in scripts/page-layout-lint.ts.",
    })
  }
  return out
}
