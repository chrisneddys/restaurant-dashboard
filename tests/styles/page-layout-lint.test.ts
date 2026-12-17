import { describe, it, expect } from "vitest"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  checkSource,
  findPageLayoutViolations,
  measureLayout,
  KNOWN,
  MAX_OPEN_BLOCKS,
  homeListItems,
} from "../../scripts/page-layout-lint"
import { COUNTER_ROUTE_GROUPS } from "../../scripts/counter-lint"

const blocks = (n: number) => Array.from({ length: n }, (_, i) => `<Section title="s${i}" />`).join("\n")
const FIXTURES = join(process.cwd(), "tests", "styles", "fixtures", "page-layout")

describe("page layout lint", () => {
  it("passes a page with the answer and four blocks", () => {
    expect(checkSource("a.tsx", blocks(MAX_OPEN_BLOCKS))).toEqual([])
  })

  it("fails a page stacking more blocks than that with no tabs", () => {
    const v = checkSource("a.tsx", blocks(MAX_OPEN_BLOCKS + 1))
    expect(v.map((x) => x.rule)).toEqual(["page-too-long"])
  })

  it("trusts a page that uses the shared Tabs", () => {
    expect(checkSource("a.tsx", `<Tabs items={t} active="a" label="View" />\n${blocks(9)}`)).toEqual([])
  })

  it("fails a fold that holds the rest of the page", () => {
    const v = checkSource("a.tsx", `<Section title="answer" />\n<Fold summary="Every figure, as before">\n${blocks(3)}\n</Fold>`)
    expect(v.map((x) => x.rule)).toEqual(["fold-holds-a-page"])
    expect(v[0].line).toBe(2)
  })

  it("does not count blocks inside a fold as open, or blocks in comments", () => {
    const src = `${blocks(4)}\n// <Section title="old" />\n<Fold summary="x">\n<Card />\n<Card />\n</Fold>\n<Section title="after" />`
    expect(checkSource("a.tsx", src)).toEqual([])
  })

  it("reads a string holding \"/*\" as a string, not a comment", () => {
    const src = `<input accept="image/*" />\n${blocks(MAX_OPEN_BLOCKS + 1)}\n{/* note */}`
    expect(checkSource("a.tsx", src).map((x) => x.rule)).toEqual(["page-too-long"])
  })

  it("takes tags on one line in source order", () => {
    const m = measureLayout(`<Fold summary="x"><Card /></Fold><Card /><Card />`)
    expect(m.folds).toEqual([{ line: 1, blocks: 1 }])
    expect(m.openBlocks).toBe(2)
  })

  describe("a home list in place of tabs", () => {
    const line = (n: number) => `<Section bare title="l${n}" data={d} placeholder={<HomeLine label="l${n}" href="/x" loading />}>\n  {(d) => <HomeLine label="l${n}" href="/x" answer={d} />}\n</Section>`
    const list = (n: number) => `<HomeList label="x">\n${Array.from({ length: n }, (_, i) => line(i)).join("\n")}\n</HomeList>`

    it("counts a line once, not its loading placeholder, and not the block that streams it", () => {
      const m = measureLayout(list(4))
      expect(m.homeLists).toEqual([{ line: 1, lines: 4, blocks: 4, mapped: false }])
      expect(m.openBlocks).toBe(0)
    })

    it("passes five lines under an answer block, with no tabs", () => {
      expect(checkSource("a.tsx", `<Section title="answer" />\n${list(5)}`)).toEqual([])
    })

    it("fails a sixth line", () => {
      const v = checkSource("a.tsx", list(6))
      expect(v.map((x) => x.rule)).toEqual(["home-list-too-long"])
    })

    it("counts sections put inside a list with no lines: a list is not a way round the page's length", () => {
      const v = checkSource("a.tsx", `<HomeList label="x">\n${blocks(9)}\n</HomeList>`)
      expect(v.map((x) => x.rule)).toEqual(["home-list-too-long"])
      expect(v[0].text).toContain("holds 9 lines")
    })

    it("fails a list that maps over rows, whose length it cannot see", () => {
      const v = checkSource("a.tsx", `<HomeList label="x">\n{rows.map((r) => <HomeLine key={r} label={r} href="/" />)}\n</HomeList>`)
      expect(v.map((x) => x.rule)).toEqual(["home-list-not-written-out"])
      expect(checkSource("a.tsx", `{rows.map((r) => <b key={r} />)}\n${list(3)}\n{more.map((r) => <i key={r} />)}`)).toEqual([])
    })

    it("counts lines beside sections once each: three lines and four sections are seven", () => {
      const bare = (n: number) => Array.from({ length: n }, (_, i) => `<HomeLine label="b${i}" href="/" />`).join("\n")
      const v = checkSource("a.tsx", `<HomeList label="x">${bare(3)}${list(4).replace(/^<HomeList label="x">|<\/HomeList>$/g, "")}</HomeList>`)
      expect(v.map((x) => x.rule)).toEqual(["home-list-too-long"])
      expect(v[0].text).toContain("holds 7 lines")
      // Each streamed line's own HomeLine is still the one line its Section is.
      expect(homeListItems(list(5))).toEqual([{ items: 5, hidden: false }])
    })

    it("fails a list whose lines are held in a variable, whose length it cannot see", () => {
      const six = Array.from({ length: 6 }, (_, i) => `<HomeLine label="l${i}" href="/" />`).join("")
      const v = checkSource("a.tsx", `const L = (<>${six}</>)\nexport function P(){ return (<HomeList label="x">{L}</HomeList>) }`)
      expect(v.map((x) => x.rule)).toEqual(["home-list-not-written-out"])
      // Text and JSX written in place are not hidden.
      expect(homeListItems(`<HomeList label="x">{" "}{ok ? <HomeLine label="a" href="/" /> : null}</HomeList>`)).toEqual([{ items: 1, hidden: false }])
    })

    it("still counts the blocks stacked outside the list", () => {
      const v = checkSource("a.tsx", `${blocks(MAX_OPEN_BLOCKS + 1)}\n${list(2)}`)
      expect(v.map((x) => x.rule)).toEqual(["page-too-long"])
    })

    // Inventory's home, the page the pattern was approved for (2026-12-07), became
    // a card per store on 2026-12-17 (layout C): no home list, and still short.
    it("holds for Inventory's home, a card per store since 2026-12-17", () => {
      const m = measureLayout(readFileSync(join(process.cwd(), "src/app/dashboard/(counter)/count/home-client.tsx"), "utf8"))
      expect(m.homeLists).toEqual([])
      expect(m.hasTabs).toBe(false)
      expect(m.openBlocks).toBeLessThanOrEqual(MAX_OPEN_BLOCKS)
    })
  })

  it("checks a page.tsx that renders its own sections", () => {
    const dir = mkdtempSync(join(tmpdir(), "page-layout-"))
    writeFileSync(join(dir, "page.tsx"), blocks(MAX_OPEN_BLOCKS + 1))
    const v = findPageLayoutViolations([dir], [])
    expect(v.map((x) => x.rule)).toEqual(["page-too-long"])
  })

  it("passes the compliant fixture", () => {
    expect(findPageLayoutViolations([FIXTURES], [])).toEqual([])
  })

  it("flags a known-list entry that no longer breaks the rules", () => {
    const fine = "tests/styles/fixtures/page-layout/fine.tsx"
    const v = findPageLayoutViolations([FIXTURES], [fine])
    expect(v.map((x) => x.rule)).toEqual(["page-layout-known-stale"])
  })

  it("flags a known-list entry whose file is gone", () => {
    const gone = "tests/styles/fixtures/page-layout/gone.tsx"
    const v = findPageLayoutViolations([FIXTURES], [gone])
    expect(v.map((x) => x.rule)).toEqual(["page-layout-known-stale"])
  })

  it("reports the real tree clean with today's known list", () => {
    expect(findPageLayoutViolations(COUNTER_ROUTE_GROUPS)).toEqual([])
  })

  it("keeps the known list from growing past the 40 files of 2026-11-20", () => {
    expect(KNOWN.length).toBeLessThanOrEqual(40)
    expect(new Set(KNOWN).size).toBe(KNOWN.length)
  })
})
