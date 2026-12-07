"use client"

import { useState } from "react"
import Link from "next/link"
import { usePathname, useSearchParams } from "next/navigation"
import { Section, useCounterTransition, usePageChrome, useSurfaceHref } from "@/components/counter"
import {
  Answer, BigNumber, Button, ButtonLink, ButtonRow, Card, Fold, Freshness, NeedsYou, Rows, Status, Tabs,
  type NeedsYouGroup, type RowsColumn,
} from "@/components/counter/ui"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { BoughtVsSoldSections, BvsView } from "@/lib/counter/adapters/bought-vs-sold"
import type { BvsRow, BvsScope, CountRef } from "@/lib/counter/bought-vs-sold"
import {
  ALL_STORES_SCOPE as ALL, FOUR_WEEK_NOTE, LAST_4_WEEKS, TIMING_NOTE, caveatLine, listWords, summarySentence,
} from "@/lib/counter/bought-vs-sold-words"
import { CountHead } from "./count-ui"

/**
 * Inventory — Summary. The question: does what we bought match what the
 * stores sold? The company first, then each store.
 *
 * What it leads with is decided by the arithmetic (`BvsRow.kind`), not here:
 * with an inventory at both ends, the gap in dollars, ranked; with none, the
 * last four weeks of bought against sold, said to be that and not what is
 * missing; a single week with no inventories shows bought and sold and no
 * difference at all, because one delivery's invoice date moves it by hundreds
 * of dollars. Nothing is flagged good or bad.
 *
 * Page layout (DESIGN.md): the answer, then three blocks: one list that is
 * the items (five, then "Show all") or the stores (`?view=stores`), what needs
 * you (three groups at most), and one fold for how it is worked out. One client for the desk and the phone. Nothing on
 * this page is pinned: no `position: sticky` or `fixed`.
 */

const ROWS_FIRST = 5

export function SummaryClient({ sections }: { sections: SectionSources<BoughtVsSoldSections> }) {
  usePageChrome({ leaf: "Summary" })
  const { pending } = useCounterTransition()
  const asked = useSearchParams().get("store")
  return (
    <>
      <CountHead sub="Does what we bought match what we sold?" />
      <div className="cu-stack">
        <Section bare title="Bought against sold" data={sections.summary} pending={pending}>
          {(d) => (d ? <Head view={d} asked={asked} /> : null)}
        </Section>
        <Section bare title="Item by item" data={sections.summary} pending={pending}>
          {(d) => (d ? <Lists key={`${d.week}:${scopeOf(d, asked).id}`} view={d} asked={asked} /> : null)}
        </Section>
        <Section bare title="Needs you" data={sections.summary} pending={pending} quietWhenEmpty quietWhenFailed>
          {(d) => (d ? <Needs view={d} asked={asked} /> : null)}
        </Section>
        <Section bare title="How this is worked out" data={sections.summary} pending={pending} quietWhenEmpty quietWhenFailed>
          {(d) => (d ? <Method view={d} /> : null)}
        </Section>
      </div>
    </>
  )
}

function scopeOf(view: BvsView, asked: string | null): BvsScope {
  return view.stores.find((s) => s.id === asked) ?? view.company
}

const usd = (n: number) => `$${Math.round(Math.abs(n)).toLocaleString("en-US")}`

/** "$1,075 more" / "$351 less": which way, in a word, never a colour. */
function signed(n: number): string {
  if (Math.round(n) === 0) return "$0"
  return `${usd(n)} ${n > 0 ? "more" : "less"}`
}

function dayOf(iso: string): string {
  return new Date(iso).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "America/Los_Angeles" })
}

function doneSay(c: CountRef): string {
  return `Done ${dayOf(c.at)}${c.by ? ` by ${c.by}` : ""}`
}

function whenOf(view: BvsView): string {
  if (view.week === LAST_4_WEEKS) return "Over the last four weeks"
  return view.inProgress ? "So far this week" : `In the week of ${view.label}`
}

function useLinks() {
  const pathname = usePathname() ?? ""
  const params = useSearchParams()
  const surface = useSurfaceHref()
  const here = (next: { week?: string; store?: string | null; view?: string | null }) => {
    const q = new URLSearchParams()
    const week = next.week ?? params.get("week")
    const store = next.store === undefined ? params.get("store") : next.store
    const view = next.view === undefined ? params.get("view") : next.view
    if (week) q.set("week", week)
    if (store) q.set("store", store)
    if (view) q.set("view", view)
    const s = q.toString()
    return s ? `${pathname}?${s}` : pathname
  }
  const inventory = (storeId: string) => surface(`/dashboard/count/walk?${new URLSearchParams({ store: storeId })}`)
  return { here, inventory, surface }
}

function Head({ view, asked }: { view: BvsView; asked: string | null }) {
  const scope = scopeOf(view, asked)
  const { here, inventory } = useLinks()
  const t = scope.totals
  const allGap = t.checked > 0 && t.compared === t.checked
  // This week's inventory is only news while this week is what is on screen.
  const week = view.inProgress && scope.id !== ALL ? view.thisWeek.find((s) => s.id === scope.id) : null
  return (
    <div className="cu-stack">
      <Tabs
        label="Weeks"
        active={view.week}
        items={[...view.weeks.filter((w) => w.key === LAST_4_WEEKS), ...view.weeks.filter((w) => w.key !== LAST_4_WEEKS)].map((w) => ({ key: w.key, label: w.label, href: here({ week: w.key }) }))}
      />
      {/* The page's own store picker: the phone shell's is 23px tall, too small to be the only way. */}
      {view.stores.length > 1 ? (
        <Tabs
          label="Store"
          active={scope.id}
          items={[{ key: ALL, label: "All stores", href: here({ store: null, view: null }) }, ...view.stores.map((s) => ({ key: s.id, label: s.name, href: here({ store: s.id, view: null }) }))]}
        />
      ) : null}
      <Answer>{summarySentence(scope, whenOf(view), view.stores.length)}</Answer>
      {t.basisDollars !== null ? (
        <BigNumber
          label={`${allGap ? "Used against sold" : "Bought against sold"} · ${view.label}`}
          value={signed(t.basisDollars)}
          vs={t.boughtDollars !== null && t.soldDollars !== null ? { change: "", tone: "flat", against: `${usd(t.boughtDollars)} ${allGap ? "used" : "bought"}, ${usd(t.soldDollars)} sold` } : undefined}
          missing={t.unpriced > 0 ? `${t.unpriced} with no price ${t.unpriced === 1 ? "is" : "are"} not in the dollars` : undefined}
        />
      ) : null}
      {allGap ? null : (
        <p className="cu-note">
          {t.basisDollars !== null && t.compared === 0 ? `${FOUR_WEEK_NOTE} ` : ""}
          {TIMING_NOTE}
        </p>
      )}
      <p className="cu-note">
        {caveatLine(scope.id === ALL ? view.stores : [scope])}
        {leftOutSay(scope)}
      </p>
      <Freshness />
      {week ? (
        week.count ? (
          <Status tone="good" plain>{doneSay(week.count)}</Status>
        ) : (
          <ButtonRow>
            <ButtonLink href={inventory(scope.id)}>Do {scope.name}&apos;s inventory</ButtonLink>
          </ButtonRow>
        )
      ) : null}
    </div>
  )
}

/**
 * "For the items on this list, 1 invoice waiting to be checked ($852 of them)
 * and 1 rejected ($2,199 of them) are left out." Only invoices with a line
 * for one of these items, and only those lines' dollars: not every rejected
 * invoice in the span. Empty when there are none.
 */
function leftOutSay(scope: BvsScope): string {
  const { waiting, rejected } = scope.leftOut
  const parts = [
    waiting.bills > 0 ? `${waiting.bills} ${waiting.bills === 1 ? "invoice" : "invoices"} waiting to be checked (${usd(waiting.spend)} of them)` : null,
    rejected.bills > 0 ? `${rejected.bills} rejected (${usd(rejected.spend)} of them)` : null,
  ].filter((p): p is string => p !== null)
  if (parts.length === 0) return ""
  return ` For the items on this list, ${parts.join(" and ")} ${waiting.bills + rejected.bills === 1 ? "is" : "are"} left out.`
}

/** The missing inventory every row shares is said once, in the note under the answer. */
const isMissingInventory = (r: BvsRow) => r.state === "needs_inventories" && !r.unsized && Boolean(r.why?.startsWith("Needs two inventories"))

/** "Bought 25 cases, sold 21 cases", in one unit, with only what is known; then why the rest is not. */
function happened(r: BvsRow): string {
  const parts: string[] = []
  if (r.bought) parts.push(`Bought ${r.bought.kitchen}`)
  if (r.used && r.opening && r.closing) parts.push(`shelf went from ${r.opening.kitchen} to ${r.closing.kitchen}`)
  if (r.sold) parts.push(`${parts.length ? "sold" : "Sold"} ${r.sold.kitchen}`)
  // Four weeks with no inventories: week by week, so a steady excess and a one-off delivery look different.
  const said = r.weekly ? `${r.weekly.said}.` : parts.length ? `${parts.join(", ")}.` : ""
  const where = r.mostly ? `Almost all of it is ${r.mostly}.` : ""
  const rejected = r.rejectedBills.length > 0
    ? `${r.rejectedBills.length === 1 ? "A rejected invoice" : `${r.rejectedBills.length} rejected invoices`} for it (${listWords(r.rejectedBills)}) ${r.rejectedBills.length === 1 ? "is" : "are"} left out.`
    : ""
  // The missing inventory most rows share is said once, over the list.
  const why = r.why && !isMissingInventory(r) ? r.why : ""
  const free = r.noCharge ? `Bought includes ${r.noCharge.kitchen} at no charge.` : ""
  return [said, where, free, why, rejected].filter(Boolean).join(" ") || "Nothing bought or sold."
}

function difference(r: BvsRow): string {
  if (r.kind === "unknown") return "Can't tell"
  // One week with no inventories: on purpose, no difference.
  if (!r.basis) return "Not yet"
  if (r.basis.dollars === null) return "No price"
  return signed(r.basis.dollars)
}

const KIND_WORDS: Record<BvsRow["kind"], string> = {
  gap: "Start and end inventory",
  four_weeks: "Bought against sold",
  week: "One week, no inventories",
  unknown: "Not known",
}

const COLUMNS: RowsColumn<BvsRow>[] = [
  { key: "item", label: "Item", slot: "title", render: (r) => r.name },
  { key: "what", label: "Bought and sold", slot: "detail", render: happened },
  { key: "diff", label: "Difference", slot: "amount", align: "end", render: difference },
  // The desk has room for it; on a phone the item's name keeps the width.
  { key: "kind", label: "What this is", slot: "hide", render: (r) => KIND_WORDS[r.kind] },
]

/**
 * The items, or the same figures store by store: two views of one block
 * (`?view=stores`), so a phone shows one list at a time.
 */
function Lists({ view, asked }: { view: BvsView; asked: string | null }) {
  const { here } = useLinks()
  const scope = scopeOf(view, asked)
  const picked = useSearchParams().get("view")
  const byStore = scope.id === ALL && view.stores.length > 1
  const stores = byStore && picked === "stores"
  return (
    <div className="cu-stack">
      {byStore ? (
        <Tabs
          label="Show"
          active={stores ? "stores" : "items"}
          items={[{ key: "items", label: "By item", href: here({ view: null }) }, { key: "stores", label: "By store", href: here({ view: "stores" }) }]}
        />
      ) : null}
      {stores ? <Stores view={view} asked={asked} /> : <Card><Items scope={scope} /></Card>}
    </div>
  )
}

function Items({ scope }: { scope: BvsScope }) {
  const [all, setAll] = useState(false)
  const rows = all ? scope.rows : scope.rows.slice(0, ROWS_FIRST)
  return (
    <div className="cu-stack">
      <Rows columns={COLUMNS} rows={rows} rowKey={(r) => r.ingredientId} />
      {scope.rows.length > ROWS_FIRST ? (
        <ButtonRow>
          <Button onClick={() => setAll((v) => !v)}>{all ? "Show fewer" : `Show all ${scope.rows.length}`}</Button>
        </ButtonRow>
      ) : null}
    </div>
  )
}

type StoreRow = { scope: BvsScope; inventory: string; href: string }

const STORE_COLUMNS: RowsColumn<StoreRow>[] = [
  { key: "store", label: "Store", slot: "title", render: (r) => <Link href={r.href}>{r.scope.name}</Link> },
  {
    key: "what",
    label: "Bought and sold",
    slot: "detail",
    render: ({ scope, inventory }) => {
      const t = scope.totals
      const money = t.boughtDollars !== null && t.soldDollars !== null
        ? `Bought ${usd(t.boughtDollars)}, sold ${usd(t.soldDollars)}, over this store's ${t.checked} ${t.checked === 1 ? "item" : "items"}.`
        : `${t.weekOnly} ${t.weekOnly === 1 ? "item has" : "items have"} bought and sold to read.`
      return `${money} ${inventory}`.trim()
    },
  },
  { key: "diff", label: "Difference", slot: "amount", align: "end", render: ({ scope }) => (scope.totals.basisDollars === null ? "Not yet" : signed(scope.totals.basisDollars)) },
]

function Stores({ view, asked }: { view: BvsView; asked: string | null }) {
  const { here } = useLinks()
  if (scopeOf(view, asked).id !== ALL || view.stores.length < 2) return null
  const company = view.company.totals
  const rows: StoreRow[] = view.stores.map((s) => {
    // This week's inventory is only said while this week is on screen.
    const week = view.inProgress ? view.thisWeek.find((w) => w.id === s.id) : null
    const inventory = week
      ? week.count ? `${doneSay(week.count)}.` : "This week's inventory is not in."
      : s.cut === "count" ? "Start and end inventory in." : ""
    return { scope: s, inventory, href: here({ store: s.id, view: null }) }
  })
  return (
    <Card>
      <div className="cu-stack">
        <Rows columns={STORE_COLUMNS} rows={rows} rowKey={(r) => r.scope.id} />
        {company.basisDollars !== null ? (
          <p className="cu-note">
            These do not add up to the figure at the top: it covers only the {company.checked} {company.checked === 1 ? "item" : "items"} every store has invoices for.
          </p>
        ) : null}
      </div>
    </Card>
  )
}

const NAMES_FIRST = 4

/** One line a store, its first few items by their kitchen names, and the rest behind "Show all". */
function GapList({ gaps }: { gaps: BvsView["gaps"] }) {
  const [all, setAll] = useState(false)
  const more = gaps.some((g) => g.items.length > NAMES_FIRST)
  return (
    <span className="cu-stack">
      {gaps.map((g) => {
        const shown = all ? g.items : g.items.slice(0, NAMES_FIRST)
        const rest = g.items.length - shown.length
        return (
          <span key={`${g.storeId}:${g.kind}`}>
            <b>{g.store}:</b> {shown.join(", ")}{rest > 0 ? ` and ${rest} more` : ""}.
          </span>
        )
      })}
      {more ? (
        <ButtonRow>
          <Button onClick={() => setAll((v) => !v)}>{all ? "Show fewer" : "Show all"}</Button>
        </ButtonRow>
      ) : null}
    </span>
  )
}

function Needs({ view, asked }: { view: BvsView; asked: string | null }) {
  const { inventory, surface } = useLinks()
  const scope = scopeOf(view, asked)
  const mine = (storeId: string | null) => scope.id === ALL || storeId === scope.id
  const groups: NeedsYouGroup[] = []

  // Only while this week is on screen: a past week's page is not the place to chase today's.
  const due = view.inProgress ? view.thisWeek.filter((s) => !s.count && mine(s.id)) : []
  if (due.length > 0) {
    groups.push({
      key: "inventories",
      what: `This week's inventory is not in at ${listWords(due.map((s) => s.name))}`,
      why: "A gap needs an inventory at the start and end of the week.",
      action: <ButtonLink href={inventory(due[0].id)}>Do {due[0].name}&apos;s inventory</ButtonLink>,
    })
  }
  const gaps = view.gaps.filter((g) => mine(g.storeId))
  const bills = gaps.filter((g) => g.kind === "bills")
  if (bills.length > 0) {
    groups.push({
      key: "bills",
      what: "Invoices are missing, so bought is not complete",
      why: <GapList gaps={bills} />,
      action: <ButtonLink href={surface("/dashboard/invoices")}>See invoices</ButtonLink>,
    })
  }
  const sizes = gaps.filter((g) => g.kind === "sizes")
  if (sizes.length > 0) {
    groups.push({
      key: "sizes",
      what: "Some boxes have no size, so part of a shelf is not in the inventory",
      why: <GapList gaps={sizes} />,
      action: <ButtonLink href={surface("/dashboard/count/setup")}>Set sizes</ButtonLink>,
    })
  }
  if (groups.length === 0) return null
  return <NeedsYou groups={groups} />
}

function Method({ view }: { view: BvsView }) {
  const starts = view.gaps.filter((g) => g.kind === "orders")
  const unlinked = [
    view.unlinkedItems > 0 ? `${Math.round(view.unlinkedItems)} items sold have no recipe linked` : null,
    view.unlinkedAddOns > 0 ? `${Math.round(view.unlinkedAddOns)} add-ons have no recipe linked` : null,
  ].filter(Boolean)
  return (
    <Fold summary="How this is worked out">
      <div className="cu-stack">
        <p className="cu-note">
          Bought is every checked invoice line matched to the item, by the date on the invoice. Sold is what the orders needed by the recipes: every order on every channel, with add-ons and &ldquo;Remove&rdquo; choices, and a topping on a delivery pack once per slider. Cancelled orders are left out.
        </p>
        <p className="cu-note">
          Where a store has an inventory at the start and end, its week runs from one to the other: used is the first inventory plus bought minus the second, and the gap is used minus sold. Without both, the page sets bought against sold, and only over four weeks, because one week mostly shows which side of Monday a delivery was invoiced.
        </p>
        <p className="cu-note">
          The company figure adds the stores, over the items every store has invoices for, so a case one store hands another cancels out.
        </p>
        {unlinked.length > 0 || view.canceledItems > 0 ? (
          <p className="cu-note">
            {unlinked.length > 0 ? `${unlinked.join(" and ")}, so they are not in sold. ` : ""}
            {view.canceledItems > 0 ? `${Math.round(view.canceledItems)} items on cancelled orders are left out.` : ""}
          </p>
        ) : null}
        {view.halalUses.length > 0 ? (
          <p className="cu-note">
            Halal add-ons rung: {listWords(view.halalUses.map((h) => `${Math.round(h.uses)} at ${h.name}`))}. They are not turned into halal beef yet, so halal beef has no sold figure and regular beef is not reduced for them.
          </p>
        ) : null}
        {starts.map((g) => (
          <p key={g.text} className="cu-note">{g.text}</p>
        ))}
      </div>
    </Fold>
  )
}
