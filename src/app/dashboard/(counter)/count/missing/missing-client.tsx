"use client"

import { useState } from "react"
import Link from "next/link"
import { Section, useCounterTransition } from "@/components/counter"
import { SureTag } from "@/components/counter/ui"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { MissingSections } from "@/lib/counter/adapters/inventory-home"
import { listWords } from "@/lib/counter/bought-vs-sold-words"
import {
  ALL, comparedSay, daysBetween, missingLine, missingNote, noneShort, rowWorking, shortDay, shortRows, trimUnmeasured, usd, type MissingBoard, type MissingRow, type MissingStore,
} from "@/lib/counter/inventory-home"
import { PAST_COUNTS_HREF } from "@/lib/counter/nav"
import { Chevron, FigureSkeleton, HeadCount, HOME, Photo, Rise, Screen, ScreenSays, useInv, useStore } from "../inventory-ui"

/**
 * Inventory — Not accounted for. The question: between a store's last two
 * inventories, how much is short of what deliveries and sales say should be
 * on the shelf?
 *
 * One store: the two figures side by side and never netted (short, and more
 * than expected), how many of the list's items they cover, then the three
 * biggest shortages with their working ("expected X, found Y") and "All N
 * items". A store with fewer than two finished inventories has no figure: it
 * says "Can't tell yet", with a way to finish the one that is waiting.
 *
 * An item whose expected amount works out below zero is in neither figure:
 * more was used than the app knows came in, so there is no sum to do. The
 * note says how many, and "All N items" lists them last, as "can't tell".
 *
 * All stores: each store's own figure or "Can't tell yet", opening the store.
 * One store picked: that store and no other.
 */
const ROWS_FIRST = 3

export function MissingClient({ sections }: { sections: SectionSources<MissingSections> }) {
  const { pending } = useCounterTransition()
  return (
    <Screen title="Not accounted for" leaf="Not accounted for">
      <p className="ih-lede">What should be on the shelf, going by deliveries, sales and trim, against what the inventory found.</p>
      <Section bare title="Not accounted for" data={sections.missing} pending={pending} placeholder={<Loading />}>
        {(d) => (d ? <Missing board={d} /> : null)}
      </Section>
    </Screen>
  )
}

function Loading() {
  return (
    <>
      <span className="sr-only" role="status">Loading</span>
      <div className="ih-card ih-pad"><div className="ih-pair"><div><FigureSkeleton /></div><div><FigureSkeleton /></div></div><span className="ih-sk ih-sk--sub" /></div>
      <div className="ih-card ih-rows">
        {[0, 1, 2].map((i) => <div key={i} className="ih-row"><span className="ih-img" /><div className="ih-row__main"><FigureSkeleton /></div></div>)}
      </div>
    </>
  )
}

function Missing({ board }: { board: MissingBoard }) {
  const picked = useStore()
  const to = useInv()
  const store = board.stores.find((s) => s.id === picked) ?? (board.stores.length === 1 ? board.stores[0] : null)
  return (
    <>
      <ScreenSays meta={store ? store.name : "All stores"} />
      {store ? <OneStore board={board} store={store} /> : <AllStores board={board} />}
      {/* Both keep the picked store: the store bar is honoured on the way out too. */}
      <div className="ih-links">
        <Link className="ih-link" href={to(PAST_COUNTS_HREF)}>Past inventories</Link>
        <Link className="ih-link" href={to("/dashboard/count/setup")}>Sizes and list</Link>
      </div>
    </>
  )
}

function AllStores({ board }: { board: MissingBoard }) {
  const to = useInv()
  const line = missingLine(board, ALL)
  const cant = board.stores.filter((s) => !s.pair)
  return (
    <>
      <div className="ih-headrow">
        <span className="ih-t20">{line.answer}</span>
        {line.sure !== "sure" ? <SureTag sure={line.sure} /> : null}
      </div>
      <Rise className="ih-card ih-rows">
        {board.stores.filter((s) => s.pair).map((s) => {
          const p = s.pair!
          return (
            <Link key={s.id} className="ih-row" href={to(`${HOME}/missing`, { store: s.id })}>
              <div className="ih-row__main">
                <b className="ih-t16">{s.name}</b>
                <span className="ih-t14">
                  {shortDay(p.fromAt)} – {shortDay(p.toAt)}{Math.round(p.extraDollars) > 0 ? ` · ${usd(p.extraDollars)} more than expected` : ""}
                </span>
              </div>
              <span className="ih-row__end">
                <b className="ih-t16">{p.shortDollars === null ? "no prices" : noneShort(p.shortDollars) ? "None short" : `${usd(p.shortDollars)} short`}</b>
              </span>
              <Chevron />
            </Link>
          )
        })}
      </Rise>
      {cant.length > 0 ? <CantTell stores={cant} /> : null}
    </>
  )
}

function OneStore({ board, store }: { board: MissingBoard; store: MissingStore }) {
  const to = useInv()
  const [all, setAll] = useState(false)
  const p = store.pair
  // The other stores that can't be compared yet, said under this one's list, with the way to finish them.
  const others = board.stores.filter((s) => s.id !== store.id && !s.pair)
  if (!p) return <CantTell stores={[store]} />
  const short = shortRows(p.rows)
  // All: the shortages, then the rest, and last the ones the app cannot do the sum for.
  const rest = p.rows.filter((r) => !short.includes(r))
  const rows: MissingRow[] = all ? [...short, ...rest.filter((r) => !r.untold), ...rest.filter((r) => r.untold)] : short.slice(0, ROWS_FIRST)
  const days = daysBetween(p.fromAt, p.toAt)
  const sure = missingLine(board, store.id).sure
  return (
    <div className="ih-cols2">
      <div>
        <Rise className="ih-card ih-pad">
          <div className="ih-headrow">
            <span className="ih-cap">{shortDay(p.fromAt)} – {shortDay(p.toAt)} · {days} {days === 1 ? "day" : "days"}</span>
            {sure !== "sure" ? <SureTag sure={sure} /> : null}
          </div>
          <div className="ih-pair">
            <div>
              <span className="ih-t14">Short</span>
              {/* Nothing compared came up short: "None", never "$0". */}
              <b className="ih-t20">{p.shortDollars === null ? "No prices" : noneShort(p.shortDollars) ? "None" : <HeadCount value={p.shortDollars} format={usd} />}</b>
              <span className="ih-t14">
                {noneShort(p.shortDollars) ? comparedSay(p.compared, p.leftOut) : `on ${p.shortItems} ${p.shortItems === 1 ? "item" : "items"}`}
              </span>
            </div>
            <div>
              <span className="ih-t14">More than expected</span>
              <b className="ih-t20"><HeadCount value={p.extraDollars} format={usd} /></b>
              <span className="ih-t14">on other items</span>
            </div>
          </div>
          <p className="ih-t14">{missingNote(board, store)}</p>
        </Rise>
      </div>
      <div>
        <div className="ih-headrow">
          <span className="ih-cap">{all ? "Every item compared" : "Biggest shortages"}</span>
          {p.rows.length > ROWS_FIRST ? (
            <button type="button" className="ih-link" aria-expanded={all} onClick={() => setAll((v) => !v)}>{all ? "Show fewer" : `All ${p.rows.length} items`}</button>
          ) : null}
        </div>
        {rows.length === 0 ? (
          <p className="ih-t14">Nothing came up short between these two inventories.</p>
        ) : (
          <Rise i={1} className="ih-card ih-rows">
            {rows.map((r) => {
              const d = r.dollars
              const rough = r.rough && !r.untold
              const noTrim = trimUnmeasured(r)
              return (
                <Link key={r.ingredientId} className="ih-row" href={to(`/dashboard/count/item/${r.ingredientId}`, { store: store.id })}>
                  <Photo rawName={r.rawName} name={r.name} ingredientId={r.ingredientId} hasPhoto={r.hasPhoto} />
                  <div className="ih-row__main">
                    <b className="ih-t16">{r.name}</b>
                    {/* Trim not measured stands in for the working, as the mock-up has it; the item page has the sum. */}
                    {noTrim ? (
                      <span className="ih-row__tags">
                        <span className="ih-flow-tag">Trim not measured</span><span className="ih-t14">none taken off</span>
                        {rough ? <SureTag sure="rough" /> : null}
                      </span>
                    ) : (
                      <>
                        <span className="ih-t14">{rowWorking(r)}</span>
                        {rough ? <span className="ih-row__tags"><SureTag sure="rough" /></span> : null}
                      </>
                    )}
                  </div>
                  <span className="ih-row__end">
                    {r.untold ? <span className="ih-t14">not in either figure</span> : <b className="ih-t16">{d === null ? "no price" : usd(d)}</b>}
                    {all && !r.untold ? <span className="ih-t14">{d === null || Math.round(d) === 0 ? "as expected" : d > 0 ? "short" : "more"}</span> : null}
                  </span>
                  <Chevron />
                </Link>
              )
            })}
          </Rise>
        )}
        {others.length > 0 ? <CantTell stores={others} /> : null}
      </div>
    </div>
  )
}

/** Stores with no second inventory to compare: no figure, and the way to get one. */
function CantTell({ stores }: { stores: MissingStore[] }) {
  const to = useInv()
  const open = stores.filter((s) => s.open)
  const one = stores.length === 1 ? stores[0] : null
  const why = open.length === stores.length
    ? open.length === 1 ? "one inventory waiting" : "one waiting at each"
    : "needs two finished inventories"
  const href = one
    ? to("/dashboard/count/walk", { store: one.id, finish: one.open ? "1" : null })
    : to(`${HOME}/week`, { store: null })
  return (
    <Rise i={2} className="ih-card ih-first">
      <div className="ih-row__main">
        <b className="ih-t16">{listWords(stores.map((s) => s.name))}</b>
        <span className="ih-wrow__name"><SureTag sure="cant" /><span className="ih-t14">{why}</span></span>
      </div>
      <Link className="ih-btn ih-btn--pri" href={href}>{open.length > 0 ? "Finish" : "Start"}</Link>
    </Rise>
  )
}
