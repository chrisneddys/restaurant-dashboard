"use client"

import { useState } from "react"
import { usePathname, useSearchParams } from "next/navigation"
import { Section, useCounterTransition, usePageChrome, useSurfaceHref } from "@/components/counter"
import {
  Answer, BigNumber, Button, ButtonLink, ButtonRow, Fold, Freshness, NeedsYou, Rows, Status, Statuses, StoreCard, StoreCardGrid, Tabs,
  type NeedsYouGroup, type RowsColumn, type Vs,
} from "@/components/counter/ui"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { BoughtVsSoldSections, BvsView } from "@/lib/counter/adapters/bought-vs-sold"
import type { BvsRow, BvsScope, CountRef } from "@/lib/counter/bought-vs-sold"
import { ALL_STORES_SCOPE as ALL, LAST_4_WEEKS, UNTRACKED_NOTE, listWords, summarySentence } from "@/lib/counter/bought-vs-sold-words"
import { CountHead } from "./count-ui"

/**
 * Inventory — Summary. The question: does what we bought match what the
 * stores sold? The company first, then each store. Every item is listed,
 * ranked by dollars; nothing is flagged good or bad.
 *
 * Page layout (DESIGN.md): the answer, then four blocks: every item (six,
 * then "Show all"), the stores, what needs you (three groups at most), and
 * one fold for how it is worked out. One client for the desk and the phone.
 */

const ROWS_FIRST = 6

export function SummaryClient({ sections }: { sections: SectionSources<BoughtVsSoldSections> }) {
  usePageChrome({ leaf: "Summary" })
  const { pending } = useCounterTransition()
  const asked = useSearchParams().get("store")
  return (
    <>
      <CountHead sub="Does what we bought match what we sold?" />
      <div className="cu-stack">
        <Section bare title="Bought versus sold" data={sections.summary} pending={pending}>
          {(d) => (d ? <Head view={d} asked={asked} /> : null)}
        </Section>
        <Section title="Every item, biggest first" data={sections.summary} pending={pending}>
          {(d) => (d ? <Items key={`${d.week}:${scopeOf(d, asked).id}`} scope={scopeOf(d, asked)} /> : null)}
        </Section>
        <Section bare title="Stores" data={sections.summary} pending={pending} quietWhenEmpty quietWhenFailed>
          {(d) => (d ? <Stores view={d} asked={asked} /> : null)}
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

function dayTime(iso: string): string {
  return new Date(iso)
    .toLocaleString("en-US", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "America/Los_Angeles" })
    .replace(" AM", " am")
    .replace(" PM", " pm")
}

function countSay(c: CountRef): string {
  return `Counted ${dayTime(c.at)}${c.by ? ` by ${c.by}` : ""}`
}

function whenOf(view: BvsView): string {
  if (view.week === LAST_4_WEEKS) return `Over the 4 weeks of ${view.label}`
  return view.inProgress ? "So far this week" : `In the week of ${view.label}`
}

function useLinks() {
  const pathname = usePathname() ?? ""
  const params = useSearchParams()
  const surface = useSurfaceHref()
  const here = (next: { week?: string; store?: string | null }) => {
    const q = new URLSearchParams()
    const week = next.week ?? params.get("week")
    const store = next.store === undefined ? params.get("store") : next.store
    if (week) q.set("week", week)
    if (store) q.set("store", store)
    const s = q.toString()
    return s ? `${pathname}?${s}` : pathname
  }
  const count = (storeId: string) => surface(`/dashboard/count/walk?${new URLSearchParams({ store: storeId })}`)
  return { here, count, surface }
}

function Head({ view, asked }: { view: BvsView; asked: string | null }) {
  const scope = scopeOf(view, asked)
  const { here, count } = useLinks()
  const t = scope.totals
  const before = view.before?.basisDollars[scope.id]
  const vs: Vs | undefined =
    view.before && before != null && t.basisDollars != null
      ? { change: signed(t.basisDollars - before), tone: "flat", against: `than ${view.before.label}` }
      : undefined
  const cantCheck = t.items - t.checked
  const week = scope.id === ALL ? null : view.thisWeek.find((s) => s.id === scope.id)
  return (
    <div className="cu-stack">
      <Tabs
        label="Week"
        active={view.week}
        items={view.weeks.map((w) => ({ key: w.key, label: w.label, href: here({ week: w.key }) }))}
      />
      {view.stores.length > 1 ? (
        <Tabs
          label="Store"
          active={scope.id}
          items={[{ key: ALL, label: "All stores", href: here({ store: null }) }, ...view.stores.map((s) => ({ key: s.id, label: s.name, href: here({ store: s.id }) }))]}
        />
      ) : null}
      <Answer>{summarySentence(scope, whenOf(view), view.stores.length)}</Answer>
      <BigNumber
        label={`${t.compared > 0 && t.compared === t.checked ? "Used but not sold" : "Bought but not sold"} · ${view.label}`}
        value={t.basisDollars === null ? null : t.basisDollars < 0 ? `−${usd(t.basisDollars)}` : usd(t.basisDollars)}
        sub={t.boughtDollars !== null && t.soldDollars !== null ? `${usd(t.boughtDollars)} bought, ${usd(t.soldDollars)} sold by the recipes` : undefined}
        vs={vs}
        missing={t.basisDollars === null ? "Nothing to compare yet" : t.unpriced > 0 ? `${t.unpriced} with no price are not in the dollars` : undefined}
      />
      <Freshness />
      <Statuses>
        <Status tone="off">Can check {t.checked} of {t.items} items</Status>
        {t.checked > 0 ? (
          <Status tone={t.compared === t.checked ? "off" : "wait"} plain>
            {t.compared === 0 ? "Shelf change not counted" : `${t.compared} counted at both ends`}
          </Status>
        ) : null}
        {cantCheck > 0 ? (
          <Status tone="wait" plain>
            {[t.noBills > 0 ? `${t.noBills} with no bills on file` : null, t.noRecipe > 0 ? `${t.noRecipe} with no recipe` : null].filter(Boolean).join(", ")}
          </Status>
        ) : null}
        {week ? (
          week.count ? <Status tone="good" plain>{countSay(week.count)}</Status> : <Status tone="wait" plain>This week&apos;s count is not in</Status>
        ) : null}
      </Statuses>
      {week && !week.count ? (
        <ButtonRow>
          <ButtonLink href={count(scope.id)} variant="primary">Count {scope.name}</ButtonLink>
        </ButtonRow>
      ) : null}
    </div>
  )
}

/** "Bought 25 cases, sold 21 cases", with only what is known. */
function happened(r: BvsRow): string {
  const parts: string[] = []
  if (r.bought) parts.push(`Bought ${r.bought.kitchen}`)
  if (r.used && r.opening && r.closing) parts.push(`shelf went from ${r.opening.kitchen} to ${r.closing.kitchen}`)
  if (r.sold) parts.push(`${parts.length ? "sold" : "Sold"} ${r.sold.kitchen}`)
  const said = parts.join(", ")
  if (r.state === "no_recipe" && r.spend > 0) return `${said || "Bought"} (${usd(r.spend)} on the bills)`
  return said || "Nothing bought or sold"
}

function difference(r: BvsRow): string {
  if (!r.basis) return "Can't tell yet"
  if (r.basis.dollars === null) return "No price on file"
  return signed(r.basis.dollars)
}

function standing(r: BvsRow) {
  if (r.state === "compared") {
    const q = r.gap!
    return <Status tone="off" plain>{q.qty === 0 ? "Used what sold" : `Used ${q.kitchen.replace("−", "")} ${q.qty > 0 ? "more" : "less"} than sold`}</Status>
  }
  const lines = r.skippedLines > 0 ? ` ${r.skippedLines} bill ${r.skippedLines === 1 ? "line is" : "lines are"} in a unit that can't be converted and not in bought.` : ""
  // The same missing count on every row is said once, over the list.
  const why = isMissingCount(r.why) ? "Shelf not counted at both ends." : (r.why ?? "")
  return <Status tone="wait" plain>{`${why}${lines}`.trim()}</Status>
}

const isMissingCount = (why: string | null) => Boolean(why?.startsWith("Needs two counts"))

/** The missing count most rows share, to say once. */
function sharedWhy(rows: BvsRow[]): string | null {
  const tally = new Map<string, number>()
  for (const r of rows) if (r.state === "needs_counts" && isMissingCount(r.why)) tally.set(r.why!, (tally.get(r.why!) ?? 0) + 1)
  return [...tally].sort((x, y) => y[1] - x[1])[0]?.[0] ?? null
}

const COLUMNS: RowsColumn<BvsRow>[] = [
  { key: "item", label: "Item", slot: "title", render: (r) => r.name },
  { key: "what", label: "Bought and sold", slot: "detail", render: happened },
  { key: "diff", label: "Bought minus sold", slot: "amount", align: "end", render: difference },
  { key: "state", label: "How sure", slot: "status", render: standing },
]

function Items({ scope }: { scope: BvsScope }) {
  const [all, setAll] = useState(false)
  const rows = all ? scope.rows : scope.rows.slice(0, ROWS_FIRST)
  const shared = sharedWhy(scope.rows)
  return (
    <div className="cu-stack">
      {shared ? <p className="cu-note">{shared} Until then each row is bought against sold, with no shelf change.</p> : null}
      <Rows columns={COLUMNS} rows={rows} rowKey={(r) => r.ingredientId} caption={`${scope.name}: bought against sold, item by item`} />
      {scope.rows.length > ROWS_FIRST ? (
        <ButtonRow>
          <Button onClick={() => setAll((v) => !v)}>{all ? "Show fewer" : `Show all ${scope.rows.length}`}</Button>
        </ButtonRow>
      ) : null}
      <p className="cu-note">{UNTRACKED_NOTE}</p>
    </div>
  )
}

function Stores({ view, asked }: { view: BvsView; asked: string | null }) {
  const { here } = useLinks()
  if (scopeOf(view, asked).id !== ALL || view.stores.length < 2) return null
  return (
    <StoreCardGrid>
      {view.stores.map((s) => {
        const count = view.thisWeek.find((w) => w.id === s.id)?.count ?? null
        const t = s.totals
        return (
          <StoreCard
            key={s.id}
            name={s.name}
            status={count ? { tone: "good", label: "This week's count is in" } : { tone: "wait", label: "This week's count is not in" }}
            figures={[
              { label: "Bought", value: t.boughtDollars === null ? "Not known" : usd(t.boughtDollars) },
              { label: "Sold", value: t.soldDollars === null ? "Not known" : usd(t.soldDollars) },
              { label: "Difference", value: t.basisDollars === null ? "Can't tell yet" : signed(t.basisDollars) },
            ]}
            note={`${count ? `${countSay(count)}. ` : ""}Can check ${t.checked} of ${t.items} items${s.cut === "count" ? ", cut at its two counts" : ""}.`}
            href={here({ store: s.id })}
          />
        )
      })}
    </StoreCardGrid>
  )
}

function Needs({ view, asked }: { view: BvsView; asked: string | null }) {
  const { count, surface } = useLinks()
  const scope = scopeOf(view, asked)
  const mine = (storeId: string | null) => scope.id === ALL || storeId === scope.id
  const groups: NeedsYouGroup[] = []

  const due = view.thisWeek.filter((s) => !s.count && mine(s.id))
  if (due.length > 0) {
    groups.push({
      key: "counts",
      what: `This week's count is not in at ${listWords(due.map((s) => s.name))}`,
      why: "Used and the gap need a count at both ends of the week.",
      action: <ButtonLink href={count(due[0].id)}>Count {due[0].name}</ButtonLink>,
    })
  }
  const gaps = view.gaps.filter((g) => mine(g.storeId))
  const bills = gaps.filter((g) => g.text.includes("no bills on file"))
  if (bills.length > 0) {
    groups.push({
      key: "bills",
      what: "Bills are missing, so bought is not complete",
      why: bills.map((g) => g.text).join(" "),
      action: <ButtonLink href={surface("/dashboard/invoices")}>See invoices</ButtonLink>,
    })
  }
  const sizes = gaps.filter((g) => g.text.includes("no size yet"))
  if (sizes.length > 0) {
    groups.push({
      key: "sizes",
      what: "Some boxes have no size, so part of a shelf is not in the count",
      why: sizes.map((g) => g.text).join(" "),
      action: <ButtonLink href={surface("/dashboard/count/setup")}>Set sizes</ButtonLink>,
    })
  }
  if (groups.length === 0) return null
  return <NeedsYou groups={groups} />
}

function Method({ view }: { view: BvsView }) {
  const starts = view.gaps.filter((g) => g.text.includes("orders start"))
  return (
    <Fold summary="How this is worked out">
      <div className="cu-stack">
        <p className="cu-note">
          Bought is every bill line matched to the item, by the date on the bill. Sold is what the orders needed by the recipes: every order on every channel, with add-ons, &ldquo;Remove&rdquo; choices and halal swaps, and a topping on a delivery pack counted once per slider. Cancelled orders are left out.
        </p>
        <p className="cu-note">
          Where a store was counted this week and the week before, its week runs from one count to the next, and used is the first count plus bought minus the second count. The gap is used minus sold. Without both counts the page can only set bought against sold, Monday to Monday.
        </p>
        <p className="cu-note">
          The company adds the stores, so a case one store hands another cancels out. {UNTRACKED_NOTE}
        </p>
        {view.unlinkedItems + view.unlinkedAddOns + view.canceledItems > 0 ? (
          <p className="cu-note">
            {[
              view.unlinkedItems > 0 ? `${Math.round(view.unlinkedItems)} items sold have no recipe linked` : null,
              view.unlinkedAddOns > 0 ? `${Math.round(view.unlinkedAddOns)} add-ons have no recipe linked` : null,
            ].filter(Boolean).join(" and ")}
            {view.unlinkedItems + view.unlinkedAddOns > 0 ? ", so they are not in sold. " : ""}
            {view.canceledItems > 0 ? `${Math.round(view.canceledItems)} items on cancelled orders are left out.` : ""}
          </p>
        ) : null}
        {starts.map((g) => (
          <p key={g.text} className="cu-note">{g.text}</p>
        ))}
      </div>
    </Fold>
  )
}
