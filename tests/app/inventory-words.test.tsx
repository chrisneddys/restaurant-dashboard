// @vitest-environment jsdom
/**
 * The owner's word is "Inventory". Nothing he reads on Summary, Items or
 * Missing may say "count", "counted" or "counts" (owner, 2026-12-06).
 *
 * Two checks, because they catch different things:
 *  1. Summary is rendered from fixture data in its four states and every
 *     visible word, label and link name is read.
 *  2. Every string and every piece of JSX text in the files those three tabs
 *     are drawn from is read off the source, so a sentence behind a branch
 *     the fixtures do not reach is still covered. Items and Missing are held
 *     by this check only.
 *
 * The addresses keep `/dashboard/count`: a path is not something he reads.
 */
import { afterEach, describe, expect, it, vi } from "vitest"
import { cleanup, render } from "@testing-library/react"
import { readFileSync } from "node:fs"
import type { ReactNode } from "react"
import { stripComments } from "../../scripts/strip-comments"

const nav = vi.hoisted(() => ({ search: "" }))
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/dashboard/count",
  useSearchParams: () => new URLSearchParams(nav.search),
}))
vi.mock("@/components/counter", () => ({
  useSurfaceHref: () => (h: string) => h,
  usePageChrome: () => {},
  useCounterTransition: () => ({ pending: false }),
  PageHead: ({ title, sub, children }: { title: string; sub?: string; children?: ReactNode }) => (
    <header><h1>{title}</h1><p>{sub}</p>{children}</header>
  ),
  SubNav: ({ items, label }: { items: Array<{ label: string; href: string }>; label: string }) => (
    <nav aria-label={label}>{items.map((i) => <a key={i.href} href={i.href}>{i.label}</a>)}</nav>
  ),
  Section: ({ title, data, children }: { title: string; data: { status: string; data?: unknown }; children: (d: unknown) => ReactNode }) => (
    <section aria-label={title}>{data.status === "ready" ? children(data.data) : null}</section>
  ),
}))

import { SummaryClient } from "@/app/dashboard/(counter)/count/summary-client"
import { ready } from "@/lib/counter/section-data"
import { COUNT_TABS } from "@/lib/counter/nav"
import { summaryView } from "./fixtures/summary-view"

/** "count" as a word or the start or end of one. These contain it and are not it. */
const ALLOWED = /\b(?:discounts?|accounts?|country|countries|counter)\b/gi
const COUNT = /count/i
const offends = (text: string) => COUNT.test(text.replace(ALLOWED, ""))

afterEach(cleanup)

describe("what the owner reads on Summary", () => {
  const states: Array<[string, Parameters<typeof summaryView>[0], string]> = [
    ["four weeks, no inventories", { weeks: 4 }, ""],
    ["one week, no inventories", { weeks: 1 }, ""],
    ["one store, an inventory at both ends", { weeks: 1, inventories: true }, "store=s_hw"],
    ["this week, with one inventory in", { weeks: 1, thisWeek: true }, ""],
  ]
  it.each(states)("%s", (_name, input, search) => {
    nav.search = search
    const { container } = render(<SummaryClient sections={{ summary: ready(summaryView(input)) }} />)
    const said = [
      container.textContent ?? "",
      ...[...container.querySelectorAll("[aria-label],[title],[alt]")].flatMap((e) => [e.getAttribute("aria-label"), e.getAttribute("title"), e.getAttribute("alt")]),
    ].filter((t): t is string => Boolean(t))
    expect(said.join(" ").length).toBeGreaterThan(200)
    expect(said.filter(offends)).toEqual([])
  })

  it("the five tab names", () => {
    expect(COUNT_TABS.map((t) => t.label).filter(offends)).toEqual([])
  })
})

/** The files Summary, Items and Missing are drawn from, words included. */
const SOURCES = [
  "src/app/dashboard/(counter)/count/summary-client.tsx",
  "src/app/dashboard/(counter)/count/items/items-client.tsx",
  "src/app/dashboard/(counter)/count/missing/missing-client.tsx",
  "src/app/dashboard/(counter)/count/count-ui.tsx",
  "src/app/dashboard/(counter)/count/shelf-ui.tsx",
  "src/app/dashboard/(counter)/count/picture-ui.tsx",
  "src/app/dashboard/(counter)/count/loading.tsx",
  "src/app/dashboard/(counter)/count/items/loading.tsx",
  "src/app/dashboard/(counter)/count/missing/loading.tsx",
  "src/lib/counter/bought-vs-sold-words.ts",
  "src/lib/counter/bought-vs-sold.ts",
  "src/lib/counter/adapters/bought-vs-sold.ts",
  "src/lib/counter/adapters/inventory-shelf.ts",
  "src/lib/counter/adapters/inventory-report.ts",
  "src/lib/counter/shelf-state.ts",
  "src/lib/counter/gap-picture.ts",
  "src/lib/counter/counted-ago.ts",
]

/** A string that is code, not words: a path, an import, a key, a class name. */
function isCode(text: string): boolean {
  const t = text.trim()
  if (/^(?:\/|@\/|\.\.?\/|https?:)/.test(t)) return true
  // No space and no capital-then-lowercase word: "count.shelf", "not_counted", "iv-count".
  return !/\s/.test(t) && !/^[A-Z][a-z]+$/.test(t)
}

/** Every string literal and every run of JSX text in a source file. */
export function wordsIn(source: string): string[] {
  const code = stripComments(source)
  const out: string[] = []
  for (const m of code.matchAll(/"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\]|\\.)*)`/g)) {
    const raw = m[1] ?? m[2] ?? m[3] ?? ""
    // A template's `${…}` holes are code; what is left is what gets printed.
    const text = raw.replace(/\$\{[^}]*\}/g, " ")
    if (text.trim() && !isCode(raw.replace(/\$\{[^}]*\}/g, "x"))) out.push(text)
  }
  for (const line of code.split("\n")) {
    for (const m of line.matchAll(/>([^<>{}]*[A-Za-z][^<>{}]*)</g)) {
      // `a > b && c < d` is a comparison, not text between two tags.
      if (/&&|\|\||=>|===|!==|;/.test(m[1])) continue
      out.push(m[1])
    }
    // Text that opens a line inside an element: "  Counted within 5%…</p>".
    const tail = /^\s*([A-Z][^<>{}=;]*)<\//.exec(line)
    if (tail) out.push(tail[1])
  }
  return out
}

describe("every string the three tabs are drawn from", () => {
  it("reads strings and JSX text, and leaves code alone", () => {
    const sample = [
      'const a = "Needs two counts"',
      "const b = `${n} not counted`",
      'const href = "/dashboard/count/items"',
      'retryAction: "count.shelf",',
      'import x from "./count-ui"',
      "<Status>Old count</Status>",
      "  Counted within 5% of the numbers.</p>",
      "if (counted > 1 && counted < 9) {}",
      "// a comment about the count",
      'const c = "Counted"',
      'const d = "A discount on the account"',
    ].join("\n")
    expect(wordsIn(sample).filter(offends)).toEqual(["Needs two counts", "  not counted", "Counted", "Old count", "Counted within 5% of the numbers."])
  })

  it.each(SOURCES)("%s", (file) => {
    expect(wordsIn(readFileSync(file, "utf8")).filter(offends)).toEqual([])
  })
})
