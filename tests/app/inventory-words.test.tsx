// @vitest-environment jsdom
/**
 * The owner's word is "Inventory". Nothing he reads anywhere in the Inventory
 * section may say "count", "counted", "counts" or "recount", as a word or as
 * part of one (owner, 2026-12-06).
 *
 * Three checks, because each catches what the others cannot:
 *  1. Every screen of the section is RENDERED in the real desk or phone shell
 *     from fixture data, and every visible word, label and field hint is read.
 *     The past-inventory pages are fed by their real adapter over a mocked
 *     database, because that adapter composes its sentences at run time.
 *  2. Every server action those screens call is run down its refusal paths
 *     (signed out, bad input, not on the account) and what it answers is read.
 *  3. Every string and piece of JSX text in the section's source is read, so a
 *     sentence behind a branch no fixture reaches is still covered.
 *
 * The addresses keep `/dashboard/count`: a path is not something he reads.
 *
 * DELIBERATE EXCEPTIONS, each by name:
 *  - `ALLOWED_WORDS`: words that contain the letters and are not the word.
 *  - `OTHER_BRANCH`: the inventory walk and its screens, owned by another
 *    branch (`count-flow-v2`), which has its own word test.
 *  - `DEVELOPER_ONLY`: strings only a developer sees (a log prefix, the
 *    monitoring page's route names).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { cleanup, render } from "@testing-library/react"
import { readFileSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"
import type { ReactElement } from "react"
import { stripComments } from "../../scripts/strip-comments"

const nav = vi.hoisted(() => ({ search: "", path: "/dashboard/count" }))
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), replace: vi.fn(), push: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => nav.path,
  useSearchParams: () => new URLSearchParams(nav.search),
  redirect: vi.fn(),
  notFound: vi.fn(),
}))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }))

/** Any model, any method: lists are empty, single rows are missing, writes touch nothing. */
const db = vi.hoisted(() => {
  const answers: Record<string, unknown> = {}
  const fallback = (method: string) =>
    method === "findMany" || method === "groupBy" ? [] : method === "count" ? 0 : method.endsWith("Many") ? { count: 0 } : null
  const models: Record<string, Record<string, (...a: unknown[]) => Promise<unknown>>> = {}
  const prisma = new Proxy({} as Record<string, unknown>, {
    get: (_t, model: string) => {
      if (model === "$transaction") return async (f: unknown) => (typeof f === "function" ? (f as (tx: unknown) => unknown)(prisma) : Promise.all(f as Promise<unknown>[]))
      if (model === "$queryRaw" || model === "$executeRaw") return async () => []
      models[model] ??= new Proxy({}, {
        get: (m: Record<string, (...a: unknown[]) => Promise<unknown>>, method: string) =>
          (m[method] ??= async () => (`${model}.${method}` in answers ? answers[`${model}.${method}`] : fallback(method))),
      })
      return models[model]
    },
  })
  return { prisma, answers }
})
vi.mock("@/lib/prisma", () => ({ prisma: db.prisma }))

const who = vi.hoisted(() => ({ signedIn: true, store: true }))
vi.mock("@/lib/auth", () => ({ authOptions: {}, hasOwnerAccess: () => true }))
vi.mock("@/lib/auth-scope", () => ({
  getSession: async () => (who.signedIn ? { user: { id: "u1", accountId: "acct", role: "OWNER" } } : null),
  requireOwnerStore: async () => {
    if (!who.signedIn) throw new Error("Unauthorized")
    if (!who.store) throw new Error("Store not found")
    return { id: "s_hw", name: "Hollywood", accountId: "acct" }
  },
}))
vi.mock("@/lib/inventory/store-inventory-context", () => ({ loadStoreInventoryContext: vi.fn(async () => ({})), runningOnHandFromContext: vi.fn(() => null) }))

import { AppShell, MTabs, PhoneShell } from "@/components/counter"
import { ready } from "@/lib/counter/section-data"
import { COUNT_TABS } from "@/lib/counter/nav"
import { awaitSections } from "@/lib/counter/adapters/types"
import { getCountSessionSectionPromises, getStockCountsSectionPromises } from "@/lib/counter/adapters/stock-counts"
import * as actions from "@/lib/counter/actions/count"
import { SummaryClient } from "@/app/dashboard/(counter)/count/summary-client"
import { ItemsClient } from "@/app/dashboard/(counter)/count/items/items-client"
import { MissingClient } from "@/app/dashboard/(counter)/count/missing/missing-client"
import { OrdersClient } from "@/app/dashboard/(counter)/count/orders/orders-client"
import { WasteClient } from "@/app/dashboard/(counter)/count/waste/waste-client"
import { ItemClient } from "@/app/dashboard/(counter)/count/item/[id]/item-client"
import { SetupClient } from "@/app/dashboard/(counter)/count/setup/setup-client"
import { CounterCountsClient } from "@/app/dashboard/(counter)/operations/inventory/counts/counter-counts-client"
import { CounterCountSessionClient } from "@/app/dashboard/(counter)/operations/inventory/counts/[id]/counter-count-session-client"
import { CounterPhoneCountsClient } from "@/app/(mobile)/m/(counter)/operations/inventory/counts/counter-phone-counts-client"
import { CounterPhoneCountSessionClient } from "@/app/(mobile)/m/(counter)/operations/inventory/counts/[id]/counter-phone-count-session-client"
import { summaryView } from "./fixtures/summary-view"
import * as fx from "./fixtures/inventory-screens"

/** Words that contain "count" and are not it. */
const ALLOWED_WORDS = ["discount", "discounts", "discounted", "account", "accounts", "country", "countries", "counter"]
const ALLOWED = new RegExp(`\\b(?:${ALLOWED_WORDS.join("|")})\\b`, "gi")
const offends = (text: string) => /count/i.test(text.replace(ALLOWED, ""))
/** Where it says it: each hit with a few words either side, so a failure names the sentence. */
function hits(texts: string[]): string[] {
  return texts.flatMap((t) => {
    const clean = t.replace(ALLOWED, (w) => "·".repeat(w.length))
    return [...clean.matchAll(/count/gi)].map((m) => t.slice(Math.max(0, m.index - 40), m.index + 45).replace(/\s+/g, " "))
  })
}

/** Everything a person can read in a rendered tree: text, names, hints and what a field holds. */
function saidIn(root: Element): string[] {
  const attrs = ["aria-label", "title", "alt", "placeholder", "data-label"]
  return [
    root.textContent ?? "",
    ...[...root.querySelectorAll("*")].flatMap((e) => [
      ...attrs.map((a) => e.getAttribute(a)),
      e instanceof HTMLInputElement && e.type !== "hidden" ? e.value : null,
      e instanceof HTMLOptionElement ? e.label : null,
    ]),
  ].filter((t): t is string => Boolean(t))
}

const today = new Date("2026-12-02T20:00:00Z")
const stores = [{ id: "s_gl", name: "Glendale", stage: "trading" }, { id: "s_hw", name: "Hollywood", stage: "trading" }] as never

function onDesk(path: string, search: string, page: ReactElement): string[] {
  nav.path = path
  nav.search = search
  const { container } = render(<AppShell stores={stores} today={today}>{page}</AppShell>)
  return saidIn(container)
}
function onPhone(path: string, search: string, page: ReactElement): string[] {
  nav.path = path
  nav.search = search
  const { container } = render(
    <div className="m-shell"><main className="m-shell__main"><PhoneShell stores={stores} today={today}>{page}</PhoneShell></main><MTabs /></div>,
  )
  return saidIn(container)
}

beforeEach(() => {
  who.signedIn = true
  who.store = true
  for (const k of Object.keys(db.answers)) delete db.answers[k]
})
afterEach(cleanup)

// Each case draws a whole shell; on a loaded machine the default five seconds is not always enough.
vi.setConfig({ testTimeout: 30_000 })

describe("every Inventory screen, rendered", () => {
  const D = "/dashboard/count"
  const screens: Array<[string, () => string[]]> = [
    ["Summary · four weeks, no inventories", () => onDesk(D, "", <SummaryClient sections={{ summary: ready(summaryView({ weeks: 4, unchecked: true })) }} />)],
    ["Summary · by store", () => onPhone("/m/count", "view=stores", <SummaryClient sections={{ summary: ready(summaryView({ weeks: 4 })) }} />)],
    ["Summary · one week, no inventories", () => onPhone("/m/count", "week=2026-11-23", <SummaryClient sections={{ summary: ready(summaryView({ weeks: 1 })) }} />)],
    ["Summary · a store with both inventories", () => onDesk(D, "store=s_hw", <SummaryClient sections={{ summary: ready(summaryView({ weeks: 1, inventories: true })) }} />)],
    ["Summary · this week", () => onPhone("/m/count", "week=2026-11-30&view=stores", <SummaryClient sections={{ summary: ready(summaryView({ weeks: 1, thisWeek: true })) }} />)],
    ["Items · one store", () => onDesk(`${D}/items`, "store=s_hw", <ItemsClient sections={{ shelf: ready(fx.shelf("s_hw")) }} />)],
    ["Items · one store, on a phone", () => onPhone("/m/count/items", "store=s_hw", <ItemsClient sections={{ shelf: ready(fx.shelf("s_hw")) }} />)],
    ["Items · every store", () => onDesk(`${D}/items`, "", <ItemsClient sections={{ shelf: ready(fx.shelf("all")) }} />)],
    ["Items · no list yet", () => onDesk(`${D}/items`, "store=s_gl", <ItemsClient sections={{ shelf: ready(fx.shelf("s_gl")) }} />)],
    ["Missing · two inventories compared", () => onDesk(`${D}/missing`, "store=s_hw", <MissingClient sections={{ report: ready(fx.report("compared")), switcher: ready(fx.switcher) }} />)],
    ["Missing · one inventory only", () => onPhone("/m/count/missing", "store=s_gl", <MissingClient sections={{ report: ready(fx.report("one")), switcher: ready(fx.switcher) }} />)],
    ["Missing · none yet", () => onDesk(`${D}/missing`, "store=s_gl", <MissingClient sections={{ report: ready(fx.report("none")), switcher: ready(fx.switcher) }} />)],
    ["Missing · every store", () => onDesk(`${D}/missing`, "", <MissingClient sections={{ report: ready(fx.report("all")), switcher: ready(fx.switcher) }} />)],
    ["Order · a draft", () => onDesk(`${D}/orders`, "store=s_hw", <OrdersClient sections={{ drafts: ready(fx.draft("draft")), switcher: ready(fx.switcher) }} />)],
    ["Order · nothing to start from", () => onPhone("/m/count/orders", "store=s_gl", <OrdersClient sections={{ drafts: ready(fx.draft("empty")), switcher: ready(fx.switcher) }} />)],
    ["Waste · one store", () => onDesk(`${D}/waste`, "store=s_hw", <WasteClient sections={{ waste: ready(fx.waste("one")), switcher: ready(fx.switcher) }} />)],
    ["Waste · every store", () => onPhone("/m/count/waste", "", <WasteClient sections={{ waste: ready(fx.waste("all")), switcher: ready(fx.switcher) }} />)],
    ["Waste · the log form", () => onPhone("/m/count/waste", "store=s_hw&log=1", <WasteClient sections={{ waste: ready(fx.waste("one")), switcher: ready(fx.switcher) }} />)],
    ["Waste · the log form with no list", () => onDesk(`${D}/waste`, "store=s_hw&log=1", <WasteClient sections={{ waste: ready(fx.waste("nolist")), switcher: ready(fx.switcher) }} />)],
    ["One item · at a store", () => onDesk(`${D}/item/i_beef`, "store=s_hw", <ItemClient sections={{ item: ready(fx.item("one")) }} />)],
    ["One item · not on an inventory there", () => onPhone("/m/count/item/i_beef", "store=s_gl", <ItemClient sections={{ item: ready(fx.item("blank")) }} />)],
    ["One item · every store", () => onDesk(`${D}/item/i_beef`, "", <ItemClient sections={{ item: ready(fx.item("all")) }} />)],
    ["One item · not on the list", () => onDesk(`${D}/item/i_gone`, "", <ItemClient sections={{ item: ready(fx.item("gone")) }} />)],
    ["Sizes and list", () => onDesk(`${D}/setup`, "", <SetupClient sections={{ setup: ready(fx.setup(true)) }} />)],
    ["Sizes and list · empty, on a phone", () => onPhone("/m/count/setup", "", <SetupClient sections={{ setup: ready(fx.setup(false)) }} />)],
  ]
  it.each(screens)("%s", (_name, draw) => {
    const said = draw()
    // The screen really drew: the phone shell alone is about 150 characters.
    expect(said.join(" ").length).toBeGreaterThan(400)
    expect(hits(said)).toEqual([])
  })

  it("the five tab names", () => {
    expect(COUNT_TABS.map((t) => t.label).filter(offends)).toEqual([])
  })
})

describe("past inventories, from the real adapter over a mocked database", () => {
  const range = { start: new Date("2026-11-01T00:00:00Z"), end: new Date("2026-12-02T00:00:00Z") }
  const line = (id: string, name: string, qty: number, estimate: number | null) => ({
    id, qtyInRecipeUnit: qty, nativeQty: qty, nativeUnit: "lb", estimatedQtyAtCount: estimate, createdAt: new Date("2026-11-28T06:00:00Z"),
    canonicalIngredient: { id: `ci_${id}`, name, recipeUnit: "lb", costPerRecipeUnit: id === "l3" ? null : 3.5 },
  })
  const session = (id: string, status: string, lines: ReturnType<typeof line>[]) => ({
    id, status, startedAt: new Date("2026-11-28T05:00:00Z"), countedAt: new Date("2026-11-28T06:39:00Z"),
    completedAt: status === "COMPLETED" ? new Date("2026-11-28T06:39:00Z") : null,
    store: { name: "Chris N Eddys - Hollywood" }, countedByUser: { name: "Chris", email: "c@example.com" }, countedByCrewMember: null, lines,
  })
  const histories: Record<string, ReturnType<typeof session>[]> = {
    "none ever": [],
    "one finished, one open, one abandoned": [
      session("sc_open", "IN_PROGRESS", [line("l1", "ground beef", 40, null)]),
      session("sc_done", "COMPLETED", [line("l2", "ground beef", 80, 92), line("l3", "pickle chips", 3, null)]),
      session("sc_gone", "ABANDONED", []),
      session("sc_first", "COMPLETED", [line("l4", "ground beef", 60, null)]),
    ],
    "only an open one": [session("sc_open", "IN_PROGRESS", [])],
  }
  const seed = (rows: ReturnType<typeof session>[]) => {
    db.answers["store.findMany"] = [{ id: "s_hw", name: "Chris N Eddys - Hollywood", accountId: "acct", isActive: true }]
    db.answers["stockCount.findMany"] = rows
    db.answers["stockCountLine.findMany"] = rows.flatMap((r) => r.lines.map((l) => ({ ...l, canonicalIngredientId: l.canonicalIngredient.id })))
    db.answers["canonicalIngredient.findMany"] = [{ id: "ci_l2", name: "ground beef", category: "Protein", recipeUnit: "lb", caseUnit: "CS", recipeUnitsPerCase: 80, innerPackUnit: null, innerPacksPerCase: null }]
  }

  it.each(Object.keys(histories))("the list · %s", async (name) => {
    seed(histories[name])
    const sections = await awaitSections(getStockCountsSectionPromises({ accountId: "acct", storeId: null, range }))
    const desk = onDesk("/dashboard/operations/inventory/counts", "", <CounterCountsClient params="" stores={stores} today={today} sections={sections as never} />)
    cleanup()
    const phone = onPhone("/m/operations/inventory/counts", "", <CounterPhoneCountsClient sections={sections} />)
    expect(desk.join(" ").length).toBeGreaterThan(600)
    expect(hits([...desk, ...phone])).toEqual([])
  })

  it.each(["sc_done", "sc_open", "sc_gone", "sc_first"])("one of them · %s", async (id) => {
    const rows = histories["one finished, one open, one abandoned"]
    seed(rows)
    const row = rows.find((r) => r.id === id)!
    db.answers["stockCount.findFirst"] = { id, status: row.status, storeId: "s_hw", startedAt: row.startedAt, countedAt: row.countedAt, store: { name: row.store.name } }
    const sections = await awaitSections(getCountSessionSectionPromises({ countId: id, accountId: "acct" }))
    const desk = onDesk(`/dashboard/operations/inventory/counts/${id}`, "", <CounterCountSessionClient title="Sat 28 Nov · Hollywood" sections={sections} />)
    cleanup()
    const phone = onPhone(`/m/operations/inventory/counts/${id}`, "", <CounterPhoneCountSessionClient title="Sat 28 Nov · Hollywood" sections={sections} />)
    expect(desk.join(" ").length).toBeGreaterThan(600)
    expect(hits([...desk, ...phone])).toEqual([])
  })
})

describe("what the server actions answer when they refuse", () => {
  type Result = { ok: boolean; error?: string; message?: string }
  const calls: Array<[string, () => Promise<Result>]> = [
    ["startCount", () => actions.startCount("s_hw")],
    ["saveCountItem · bad input", () => actions.saveCountItem({ countId: "", itemId: "", values: [-1] } as never)],
    ["saveCountItem", () => actions.saveCountItem({ countId: "c1", itemId: "i1", values: [1] } as never)],
    ["finishCount", () => actions.finishCount("c1")],
    ["loadCountView", () => actions.loadCountView("s_hw") as Promise<Result>],
    ["logWaste · bad input", () => actions.logWaste({} as never)],
    ["logWaste", () => actions.logWaste({ storeId: "s_hw", ingredientId: "i1", qty: 1, unit: "lb", reason: "dropped" } as never)],
    ["deleteWaste", () => actions.deleteWaste("w1")],
    ["addCountItem", () => actions.addCountItem({ ingredientId: "i1", area: "fridge" })],
    ["saveCountItemSetup · bad input", () => actions.saveCountItemSetup({} as never)],
    ["saveCountItemSetup", () => actions.saveCountItemSetup({ id: "ci1", area: "fridge", layers: [{ label: "Cases", qty: 1, of: "lb" }] } as never)],
    ["moveCountItem", () => actions.moveCountItem({ id: "ci1", dir: "up" })],
    ["removeCountItem", () => actions.removeCountItem("ci1")],
    ["addTopSpendItems", () => actions.addTopSpendItems()],
    ["setDraftSkipCount · on", () => actions.setDraftSkipCount("s_hw", true)],
    ["setDraftSkipCount · off", () => actions.setDraftSkipCount("s_hw", false)],
  ]
  /** Refusals written by files this branch may not edit. Each is on the walk, not on a page listed above. */
  const OTHER_BRANCH_ANSWERS = ["This item's setup changed. Reload and count it again"]

  it.each([["signed in, nothing on the account", true, true], ["signed out", false, true], ["a store that is not theirs", true, false]] as const)(
    "%s",
    async (_name, signedIn, store) => {
      const quiet = vi.spyOn(console, "error").mockImplementation(() => {})
      who.signedIn = signedIn
      who.store = store
      const said: string[] = []
      for (const [, call] of calls) {
        const r = await call()
        said.push(r.error ?? r.message ?? "")
      }
      quiet.mockRestore()
      expect(said.filter(Boolean).length).toBeGreaterThan(8)
      expect(hits(said.filter((t) => !OTHER_BRANCH_ANSWERS.includes(t)))).toEqual([])
    },
  )

  it("covers every action the file exports", () => {
    const called = new Set(calls.map(([name]) => name.split(" ")[0]))
    expect(Object.keys(actions).filter((k) => typeof (actions as Record<string, unknown>)[k] === "function").filter((k) => !called.has(k))).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// The source
// ---------------------------------------------------------------------------

/** The inventory walk and its screens: another branch (`count-flow-v2`) owns them and tests their words. */
const OTHER_BRANCH = [/[/\\]count[/\\]walk[/\\]/, /[/\\]count[/\\]owner-count\.tsx$/, /[/\\]count[/\\]count-walk(-client)?\.tsx$/, /[/\\]lib[/\\]inventory[/\\]count-core\.ts$/]
/** Strings only a developer sees. */
const DEVELOPER_ONLY = ["[count action]"]

function tsFilesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    return statSync(p).isDirectory() ? tsFilesUnder(p) : /\.tsx?$/.test(name) ? [p] : []
  })
}

const SOURCES = [
  ...tsFilesUnder("src/app/dashboard/(counter)/count"),
  ...tsFilesUnder("src/app/(mobile)/m/(counter)/count"),
  ...tsFilesUnder("src/app/dashboard/(counter)/operations/inventory"),
  ...tsFilesUnder("src/app/(mobile)/m/(counter)/operations/inventory"),
  "src/lib/counter/actions/count.ts",
  "src/app/actions/inventory/count-entry-actions.ts",
  "src/app/actions/inventory/stock-count-actions.ts",
  "src/lib/counter/use-count-entry.ts",
  "src/lib/counter/ask-context.ts",
  "src/lib/counter/bought-vs-sold-words.ts",
  "src/lib/counter/bought-vs-sold.ts",
  "src/lib/counter/adapters/bought-vs-sold.ts",
  "src/lib/counter/adapters/inventory-shelf.ts",
  "src/lib/counter/adapters/inventory-report.ts",
  "src/lib/counter/adapters/inventory-item.ts",
  "src/lib/counter/adapters/inventory-waste.ts",
  "src/lib/counter/adapters/count.ts",
  "src/lib/counter/adapters/stock-counts.ts",
  "src/lib/counter/adapters/draft-orders.ts",
  "src/lib/counter/draft-orders.ts",
  "src/lib/counter/shelf-state.ts",
  "src/lib/counter/gap-picture.ts",
  "src/lib/counter/counted-ago.ts",
  "src/lib/counter/count-layers.ts",
  "src/lib/counter/waste-picture.ts",
  "src/lib/counter/waste-reasons.ts",
  "src/lib/inventory/count-week-text.ts",
  "src/lib/inventory/count-closed.ts",
].filter((f) => !OTHER_BRANCH.some((re) => re.test(f)))

/** A string that is code, not words: a path, an import, a key, a class name. */
function isCode(text: string): boolean {
  const t = text.trim()
  if (/^(?:\/|@\/|\.\.?\/|https?:)/.test(t)) return true
  if (/\s/.test(t)) return false
  // One token. A word is prose when it is capitalised ("Counted", "Recount?")
  // or closes like a sentence ("counted."); a bare lowercase token is a key
  // or a class name ("counted", "count.shelf", "not_counted", "iv-count").
  return !(/^[A-Z][a-z]+[.?!:,]?$/.test(t) || /^[a-z]+[.?!]$/.test(t))
}

/** Every string literal and every run of JSX text in a source file, with a template's `${…}` holes taken out. */
function wordsIn(source: string): string[] {
  const code = stripComments(source)
  const out: string[] = []
  for (const m of code.matchAll(/"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\]|\\.)*)`/g)) {
    const raw = m[1] ?? m[2] ?? m[3] ?? ""
    const text = raw.replace(/\$\{[^}]*\}/g, " ")
    if (text.trim() && !isCode(raw.replace(/\$\{[^}]*\}/g, "x")) && !DEVELOPER_ONLY.includes(raw)) out.push(text)
  }
  for (const line of code.split("\n")) {
    for (const m of line.matchAll(/>([^<>{}]*[A-Za-z][^<>{}]*)</g)) {
      // `a > b && c < d` is a comparison, not text between two tags.
      if (/&&|\|\||=>|===|!==|;/.test(m[1])) continue
      out.push(m[1])
    }
    // A line of prose inside an element, with tags and `{…}` holes taken out:
    // "  {n} counted {n === 1 ? "item has" : "items have"} enough.</p>".
    let rest = line.replace(/<[^<>]*>/g, " ")
    while (/\{[^{}]*\}/.test(rest)) rest = rest.replace(/\{[^{}]*\}/g, " ")
    rest = rest.replace(/&[a-z]+;/g, "'").replace(/\s+/g, " ").trim()
    // Three words or more, opening with a capital or closing like a sentence: `stores, store, counts,` is a list of names.
    const prose = /^[A-Za-z0-9 ,.'’:%+−—!?$·/-]+$/.test(rest) && rest.split(" ").length >= 3 && (/^['A-Z]/.test(rest) || /[.?!]$/.test(rest))
    // `key: value,` and `? a : b` are code, as is anything opening with a keyword.
    const code = /^\w+\??:\s/.test(rest) || /^[?:]/.test(rest) || /^(?:const|let|return|if|else|export|import|function|type|case|for|while|await|new|throw|default|interface)\b/.test(rest)
    if (prose && !code) out.push(rest)
  }
  return out
}

describe("every string in the section's source", () => {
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
      'const e = "a partial recount"',
      'const f = "counted."',
      'const g = "Recount?"',
      'const key = "counted"',
      '        {n} counted {n === 1 ? "item has" : "items have"} enough and are left off.</p>',
      "    stores, store, counts,",
      "            More counted than the numbers say, often a delivery.",
      "  return counted",
    ].join("\n")
    expect([...new Set(wordsIn(sample).filter(offends))]).toEqual([
      "Needs two counts", "  not counted", "Counted", "a partial recount", "counted.", "Recount?", "Old count", "Counted within 5% of the numbers.",
      "counted enough and are left off.", "More counted than the numbers say, often a delivery.",
    ])
  })

  it("covers the whole section", () => {
    expect(SOURCES.length).toBeGreaterThan(60)
  })

  it.each(SOURCES)("%s", (file) => {
    expect(wordsIn(readFileSync(file, "utf8")).filter(offends)).toEqual([])
  })
})
