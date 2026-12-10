"use client"

import { useState, type CSSProperties } from "react"
import Link from "next/link"
import { Section, useCounterTransition } from "@/components/counter"
import { Fold, SureTag } from "@/components/counter/ui"
import type { SectionSource } from "@/lib/counter/section-data"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { BoughtSections } from "@/lib/counter/adapters/inventory-home"
import type { BvsView } from "@/lib/counter/adapters/bought-vs-sold"
import type { BvsRow, BvsScope } from "@/lib/counter/bought-vs-sold"
import { LAST_4_WEEKS } from "@/lib/counter/bought-vs-sold-words"
import {
  ALL, axisShare, boughtLine, boxNum, coverSay, daySay, directionParts, directionSay, foundSay, invoicesMissing, invoicesWord, itemFinding, itemLook, looksByGap, missingMarkSay, rowBox, rowCantTellSay, rowSay, usd,
  type MissingBoard, type MissingRow, type MissingStore,
} from "@/lib/counter/inventory-home"
import { Breakdown } from "../breakdown"
import { FigureSkeleton, HeadCount, Photo, Rise, Screen, ScreenSays, Sheet, useInv, useQuery, useStore } from "../inventory-ui"

/**
 * Inventory — Bought vs sold. The question: over the last four weeks, did the
 * stores buy more of each ingredient than their sales used, or less?
 *
 * One block for the answer: a centred axis, sold more to the left and bought
 * more to the right, the company's bar first and a bar per store. Invoices
 * not checked yet are counted in (owner, 2026-12-09), so a figure on one is
 * tagged rough and the axis says how many there are. Then one list: the five biggest differences, each with
 * its photo and which way it went, and "Show all N".
 *
 * Tapping an item opens its sheet (`?item=`): each store's four weeks as
 * small charts in the item's own box, a plain verdict per store, one sentence
 * the weeks support, and a link to the item's own page, which lists the
 * invoices it came in on. The sheet reads
 * what the last inventory found from the same figures "Not accounted for"
 * shows; with a store picked that has the item on its last two inventories,
 * it draws that store's breakdown under the week bars (the one-item page's
 * `Breakdown`), and says when there aren't two inventories to draw it from.
 *
 * Nothing here is called good or bad: bought is by the invoice date, and
 * without an inventory at both ends this is bought against sold, not what is
 * missing.
 */
const ROWS_FIRST = 5

export function BoughtClient({ sections }: { sections: SectionSources<BoughtSections> }) {
  const { pending } = useCounterTransition()
  return (
    <Screen title="Bought vs sold" leaf="Bought vs sold" drop={["item"]}>
      <p className="ih-lede">Ingredients you paid for, against what your sales used. Only items with both an invoice and a recipe are included.</p>
      <Section bare title="Bought vs sold" data={sections.bought} pending={pending} placeholder={<Loading />}>
        {(d) => (d ? <Bought view={d} found={sections.missing} /> : null)}
      </Section>
    </Screen>
  )
}

function Loading() {
  return (
    <>
      <span className="sr-only" role="status">Loading</span>
      <div className="ih-card ih-axis">
        {[0, 1, 2, 3].map((i) => <div key={i} className="ih-axis__row"><FigureSkeleton /></div>)}
      </div>
      <div className="ih-card ih-rows">
        {[0, 1, 2, 3, 4].map((i) => <div key={i} className="ih-item"><span className="ih-img" /><div className="ih-row__main"><FigureSkeleton /></div></div>)}
      </div>
    </>
  )
}

function Bought({ view, found }: { view: BvsView; found: SectionSource<MissingBoard | null> }) {
  const picked = useStore()
  const query = useQuery()
  const [all, setAll] = useState(false)
  const scope = view.stores.find((s) => s.id === picked) ?? view.company
  const waiting = view.company.unchecked
  const biggest = Math.max(1, ...[view.company, ...view.stores].map((s) => Math.abs(s.totals.basisDollars ?? 0)))
  const marked = invoicesMissing(scope, view.stores)
  // Rows with a figure first, biggest first; rows marked "invoices missing" after them, so the first five are answers.
  const ranked = [...scope.rows.filter((r) => !marked.has(r.ingredientId)), ...scope.rows.filter((r) => marked.has(r.ingredientId))]
  // The first list holds only rows that have a figure; the rest are counted in one line under it.
  const sized = ranked.filter((r) => !marked.has(r.ingredientId) && r.basis?.dollars != null)
  const rows = all ? ranked : sized.slice(0, ROWS_FIRST)
  const top = Math.max(1, ...sized.map((r) => Math.abs(r.basis!.dollars!)))
  const markSay = missingMarkSay(ranked.filter((r) => marked.has(r.ingredientId)).length)
  // The sheet follows the store bar: the picked store's own row, the company's with All.
  const asked = query.get("item")
  const open = scope.rows.find((r) => r.ingredientId === asked) ?? view.company.rows.find((r) => r.ingredientId === asked) ?? null
  const sure = boughtLine(view.company).sure
  const oneWeek = view.week !== LAST_4_WEEKS
  return (
    <div className="ih-cols2">
      <ScreenSays meta={view.label} />
      {oneWeek ? (
        <p className="ih-t14">
          This is one week, {view.label}. One week of invoices against one week of sales is mostly delivery dates, so no difference is given for it.{" "}
          <Link className="ih-link" href={query.href({ week: null })}>See the last 4 weeks</Link>
        </p>
      ) : null}
      <div>
        <Rise className="ih-card ih-axis">
          <div className="ih-axis__key ih-cap">
            <span>← Sold<span className="ih-axis__more"> more</span></span>
            {sure !== "sure" ? <SureTag sure={sure} /> : null}
            <span>Bought<span className="ih-axis__more"> more</span> →</span>
          </div>
          <AxisRow scope={view.company} name="All stores" long current={scope.id === ALL} href={query.href({ store: null })} biggest={biggest} i={0}>
            {waiting.bills > 0 ? (
              <span className="ih-t14">
                {waiting.bills} unchecked {waiting.bills === 1 ? "invoice" : "invoices"} ({usd(waiting.spend)}) included, so the figures on {waiting.bills === 1 ? "it" : "them"} are rough
              </span>
            ) : null}
          </AxisRow>
          {view.stores.length > 1 ? view.stores.map((s, i) => (
            <AxisRow key={s.id} scope={s} name={s.name} current={scope.id === s.id} href={query.href({ store: s.id })} biggest={biggest} i={i + 1} />
          )) : null}
          {coverSay(view.company, view.stores) ? (
            <Fold summary="Why the bars don't add up">
              <p className="ih-t14">{coverSay(view.company, view.stores)}</p>
            </Fold>
          ) : null}
        </Rise>
      </div>
      <div>
        <div className="ih-headrow">
          <span className="ih-cap">{scope.id === ALL ? "Biggest gaps" : `Biggest gaps at ${scope.name}`} · tap one</span>
          {ranked.length > rows.length || all ? (
            <button type="button" className="ih-link" aria-expanded={all} onClick={() => setAll((v) => !v)}>{all ? "Show fewer" : `Show all ${ranked.length}`}</button>
          ) : null}
        </div>
        {ranked.length === 0 ? (
          <p className="ih-t14">Nothing to compare here yet: no item has both an invoice and a recipe at {scope.name}.</p>
        ) : rows.length === 0 ? null : (
          <Rise i={1} className="ih-card">
            {rows.map((r, i) => <ItemRow key={r.ingredientId} row={r} marked={marked.has(r.ingredientId)} top={top} i={i} onOpen={() => query.push({ item: r.ingredientId })} />)}
          </Rise>
        )}
        {markSay ? <p className="ih-t14">{markSay}</p> : null}
      </div>
      <ItemSheet view={view} scope={scope} row={open} marked={open ? marked.has(open.ingredientId) : false} found={found} onClose={() => query.replace({ item: null })} />
    </div>
  )
}

function AxisRow({
  scope, name, long = false, current, href, biggest, i, children,
}: {
  scope: BvsScope; name: string; long?: boolean; current: boolean; href: string; biggest: number; i: number; children?: React.ReactNode
}) {
  const d = scope.totals.basisDollars
  const say = directionSay(d, long)
  // The company's row is the screen's headline: its dollars count up once, when the screen opens.
  const parts = long ? directionParts(d) : null
  const head = parts && d !== null && Math.round(d) !== 0
    ? <>{parts.verb} <HeadCount value={Math.abs(d)} format={usd} /> more {parts.tail}</>
    : say
  const go = (e: React.MouseEvent) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    e.preventDefault()
    window.history.pushState(null, "", href)
  }
  return (
    <Link className="ih-axis__row" href={href} aria-current={current ? "true" : undefined} scroll={false} prefetch={false} onClick={go}>
      <span className="ih-axis__say">
        <b>{name}: {head ?? "can't tell yet"}</b>
        {scope.totals.noBills > 0 && scope.id !== ALL ? <span>{scope.totals.noBills} no invoice</span> : null}
      </span>
      <div className="ih-ax" aria-hidden="true">
        {d !== null ? <i data-side={d < 0 ? "sold" : "bought"} style={{ width: `${Math.round(axisShare(d, biggest) * 100)}%`, "--i": i } as CSSProperties} /> : null}
      </div>
      {children}
    </Link>
  )
}

function ItemRow({ row: r, marked, top, i, onOpen }: { row: BvsRow; marked: boolean; top: number; i: number; onOpen: () => void }) {
  const say = rowSay(r, marked)
  // Marked "invoices missing": no bar either, since its length would be the dollar figure.
  const d = marked ? null : (r.basis?.dollars ?? null)
  return (
    <button type="button" className="ih-item" onClick={onOpen} aria-haspopup="dialog">
      <Photo rawName={r.rawName} name={r.name} ingredientId={r.ingredientId} hasPhoto={r.hasPhoto} />
      <span className="ih-row__main">
        <b className="ih-t16">{r.name}</b>
        {d !== null ? (
          <span className="ih-ax ih-ax--sm" aria-hidden="true">
            <i data-side={d < 0 ? "sold" : "bought"} style={{ width: `${Math.round(axisShare(d, top) * 100)}%`, "--i": i } as CSSProperties} />
          </span>
        ) : null}
      </span>
      <span className="ih-row__end">
        {say.amount ? <b className="ih-t16">{say.amount}</b> : null}
        <span className="ih-t14">{say.words}</span>
      </span>
    </button>
  )
}

/** The four finished weeks' first days, oldest first: "9", "16", "23", "30 Nov". */
function weekLabels(view: BvsView): string[] {
  const keys = view.weeks.filter((w) => !w.inProgress && w.key !== LAST_4_WEEKS).map((w) => w.key).sort()
  return keys.map((k, i) => {
    const say = daySay(`${k}T20:00:00Z`).split(" ")
    return i === keys.length - 1 ? `${say[1]} ${say[2]}` : say[1]
  })
}

function ItemSheet({ view, scope, row, marked, found, onClose }: { view: BvsView; scope: BvsScope; row: BvsRow | null; marked: boolean; found: SectionSource<MissingBoard | null>; onClose: () => void }) {
  const to = useInv()
  // The sheet keeps its last item while it slides shut.
  const [last, setLast] = useState(row)
  if (row && row !== last) setLast(row)
  const r = row ?? last
  if (!r) return <Sheet open={false} onClose={onClose} title="Item">{null}</Sheet>
  // With a store picked it leads, and the other stores follow for comparison. With All, every store, biggest gap first.
  const one = scope.id !== ALL ? scope : null
  const all = itemLook(view.stores, r.ingredientId, r.box)
  const looks = one ? [...all.filter((l) => l.id === one.id), ...looksByGap(all.filter((l) => l.id !== one.id))] : looksByGap(all)
  const finding = itemFinding(one ? looks.filter((l) => l.id === one.id) : looks, r.box.label)
  const peak = Math.max(1e-9, ...looks.flatMap((l) => (l.weeks ? [...l.weeks.cameIn, ...l.weeks.used] : [])))
  const labels = weekLabels(view)
  const charted = looks.some((l) => l.weeks)
  // The list's own rule: a row marked "invoices missing" there gets no figure here either.
  const parts = marked ? null : directionParts(r.basis?.dollars ?? null)
  const sub = (
    <span className="ih-t14">
      {one ? one.name : "All stores"}:{" "}
      {parts ? <>{parts.verb} <b className="ih-ink">{parts.figure}</b>{parts.tail ? ` ${parts.tail}` : ""}</> : marked ? "invoices missing, so no figure" : (r.why ?? "can't tell yet")}
    </span>
  )
  return (
    <Sheet open={row !== null} onClose={onClose} title={r.name} lead={<Photo rawName={r.rawName} name={r.name} ingredientId={r.ingredientId} hasPhoto={r.hasPhoto} lg />} sub={sub}>
      <div className="ih-headrow">
        <span className="ih-cap">{r.box.label}, by store</span>
        {charted ? (
          <span className="ih-key">
            <span><i data-k="in" aria-hidden="true" /><b className="ih-ink">came in</b></span>
            <span><i data-k="used" aria-hidden="true" />used</span>
          </span>
        ) : null}
      </div>
      <div>
        {looks.map((l, si) => (
          <div key={l.id} className="ih-look" data-lead={one && l.id === one.id ? "" : undefined}>
            {one && si === 1 ? <span className="ih-cap ih-look__also">Other stores, for comparison</span> : null}
            <div>
              <div className="ih-look__top">
                <b className="ih-t16">{l.name}</b>
                <span className="ih-t14">{l.cameIn === null ? "no invoices" : `${boxNum(l.cameIn)} in`}{l.used === null ? "" : ` · ${boxNum(l.used)} used`}</span>
              </div>
              <b className="ih-look__say">{l.verdict}</b>
            </div>
            {l.weeks ? (
              <div className="ih-cols" role="img" aria-label={`${l.name}, week by week, in ${r.box.label}. Came in: ${l.weeks.cameIn.map(boxNum).join(", ")} ${r.box.label}. Used: ${l.weeks.used.map(boxNum).join(", ")} ${r.box.label}.`}>
                {l.weeks.cameIn.map((q, w) => (
                  <span key={w}>
                    <i data-k="in" style={{ height: `${Math.round((q / peak) * 100)}%`, "--i": si * 4 + w } as CSSProperties} />
                    <i data-k="used" style={{ height: `${Math.round((l.weeks!.used[w] / peak) * 100)}%`, "--i": si * 4 + w } as CSSProperties} />
                  </span>
                ))}
              </div>
            ) : <span />}
          </div>
        ))}
        {charted && labels.length > 0 ? (
          <div className="ih-weeks">
            <span>week of</span>
            <span className="ih-weeks__n" style={{ gridTemplateColumns: `repeat(${labels.length}, auto)` }}>{labels.map((l) => <span key={l}>{l}</span>)}</span>
          </div>
        ) : null}
      </div>
      {one ? (
        <Section bare title="Since the last inventory" data={found} quietWhenEmpty quietWhenFailed placeholder={<span className="ih-sk ih-sk--block" />}>
          {(m) => <SinceLast board={m} storeId={one.id} ingredientId={r.ingredientId} box={r.box} unit={r.unit} />}
        </Section>
      ) : null}
      <div className="ih-note">
        {finding?.lead ? <p><b>{finding.lead}.</b> {finding.detail}</p> : null}
        {finding?.gaps ? <p className={finding.lead ? "ih-t14" : undefined}>{finding.gaps}</p> : null}
        {!finding ? <p className="ih-t14">Nothing stands out week by week.</p> : null}
        <Section bare title="What the last inventory found" data={found} quietWhenEmpty quietWhenFailed placeholder={<span className="ih-sk ih-sk--sub" />}>
          {(m) => <Found board={m} ingredientId={r.ingredientId} box={r.box} unit={r.unit} lead={one?.id ?? null} />}
        </Section>
      </div>
      <div className="ih-foot">
        <button type="button" className="ih-btn" onClick={onClose}>Close</button>
        <Link className="ih-btn ih-btn--pri" href={to(`/dashboard/ingredients/${r.ingredientId}`)}>{invoicesWord(r.name)}</Link>
      </div>
    </Sheet>
  )
}

/** The store's row for the item when its sum can be done, so the breakdown can be drawn from it. */
function summed(s: MissingStore | undefined, ingredientId: string): MissingRow | null {
  const row = s?.pair?.rows.find((x) => x.ingredientId === ingredientId) ?? null
  return row && !row.untold && row.expected !== null ? row : null
}

/**
 * The picked store's breakdown of the item between its last two inventories,
 * from the Not accounted for row the sheet already has: the shelf amounts in
 * the sheet's box, sized in the row's unit (`rowBox`). No two inventories, or
 * the item not on both, says so.
 */
function SinceLast({ board, storeId, ingredientId, box, unit }: { board: MissingBoard | null; storeId: string; ingredientId: string; box: { label: string; per: number }; unit: string }) {
  const s = board?.stores.find((x) => x.id === storeId)
  if (!s) return null
  const row = summed(s, ingredientId)
  const p = s.pair
  if (row && p) {
    return (
      <section aria-label="Since the last inventory">
        <Breakdown row={row} from={daySay(p.fromAt)} to={daySay(p.toAt)} unit={row.unit} box={rowBox(box, unit)} />
      </section>
    )
  }
  const other = p?.rows.find((x) => x.ingredientId === ingredientId)
  const say = !p
    ? `${s.name} needs two finished inventories before this item's breakdown can be drawn.`
    : other
      ? `No breakdown at ${s.name}: ${rowCantTellSay(other).replace(/^can't tell: /, "")}.`
      : `This item was not on both of ${s.name}'s last two inventories, so there is no breakdown.`
  return <p className="ih-t14">{say}</p>
}

/** What each store's last inventory found of the item, against what was expected, in the sheet's own box sized in the row's unit (`rowBox`), or the row's unit with no box. Facts only. */
function Found({ board, ingredientId, box, unit, lead }: { board: MissingBoard | null; ingredientId: string; box: { label: string; per: number }; unit: string; lead: string | null }) {
  if (!board) return null
  // The picked store's first, as the sheet above it leads with that store; left out when its breakdown above already says it.
  const drawn = lead && summed(board.stores.find((s) => s.id === lead), ingredientId) ? lead : null
  const stores = lead ? [...board.stores.filter((s) => s.id === lead && s.id !== drawn), ...board.stores.filter((s) => s.id !== lead)] : board.stores
  const said = stores.flatMap((s) => {
    const row = s.pair?.rows.find((x) => x.ingredientId === ingredientId)
    const say = row && s.pair ? foundSay(s.name, s.pair.toAt, row, rowBox(box, unit) ?? { label: row.unit, per: 1 }) : null
    return say ? [say] : []
  })
  if (said.length === 0) return null
  return <p className="ih-t14">{said.join(" ")}</p>
}
