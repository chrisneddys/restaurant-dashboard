"use client"

import { useEffect, useState, type CSSProperties } from "react"
import type { ItemDetail, PlainRow, PlainWeek } from "@/lib/counter/adapters/inventory-plain"
import { openItem, type Loaded } from "@/lib/counter/actions/inventory-plain"
import { Button, ButtonLink } from "@/components/counter/ui"
import { barShares, deltaWords, itemWhy, num, usdWords, type PlainFigures } from "@/lib/counter/inventory-plain"
import { packBreakdown } from "@/lib/counter/pack-breakdown"
import { moveSums, type PlainMove } from "@/lib/counter/inventory-moves"
import { StoreSquare, useInv } from "../inventory-ui"
import { PlainPill, StackBar } from "../plain-ui"
import { PackDrawing } from "../unit-drawings"
import { ItemMoves } from "./moves"

/**
 * An item opened in place: the sum drawn as boxes in the order it is done
 * (on the shelf last time + bought − sold − left now = missing), one
 * sentence, where each figure comes from, the same item at the other stores
 * and its week by week. Stock moved to or from another store is its own box
 * in the sum ("moved to Glendale", "came from Hollywood"), with each move and
 * its Undo under it and the "Moved to another store" button. The sum is already on the page; the rest is read the
 * first time the item is opened (`openItem`), never with the page.
 */
/**
 * What opening an item read, kept for as long as the page holds this week's
 * figures: closing an item and opening it again shows it at once instead of
 * asking the server a second time. Held against the week object itself, so a
 * Refresh, a move, an edited inventory or another week (each hands the screen
 * a new week) starts empty, and nothing outlives the figures it was read with.
 */
const READ = new WeakMap<PlainWeek, Map<string, ItemDetail>>()

export function ItemOpen({ row, week }: { row: PlainRow; week: PlainWeek }) {
  const storeId = week.storeId
  const weekId = week.countId
  const kept = READ.get(week)?.get(row.id) ?? null
  const [got, setGot] = useState<Loaded<ItemDetail> | null>(kept ? { ok: true, data: kept } : null)
  const [tries, setTries] = useState(0)
  useEffect(() => {
    if (tries === 0 && READ.get(week)?.has(row.id)) return
    let live = true
    openItem({ storeId, ingredientId: row.id, week: weekId }).then(
      (r) => {
        if (r.ok) {
          const of = READ.get(week) ?? new Map<string, ItemDetail>()
          of.set(row.id, r.data)
          READ.set(week, of)
        }
        if (live) setGot(r)
      },
      () => live && setGot({ ok: false, error: "This did not load. Try again." }),
    )
    return () => {
      live = false
    }
  }, [week, storeId, row.id, weekId, tries])
  const to = useInv()
  const { figs, unit } = row
  const noun = unit?.noun ?? ""
  const detail = got?.ok ? got.data : null
  const pack = packBreakdown({ rawName: row.rawName, unit, boxes: row.boxes, trimNote: detail?.trimNote ?? null, sold: figs.sold })
  return (
    <div className="ip-detail" data-fresh="">
      <p className="ip-detail__why"><b>{itemWhy(figs, unit)}</b></p>
      {figs.tag === "cant" && /Sizes and list/.test(figs.reason ?? "") ? (
        <span><ButtonLink href={to("/dashboard/count/setup")}>Add the size</ButtonLink></span>
      ) : null}
      <Sum figs={figs} moves={row.moves} delta={row.before && figs.tag !== "cant" && row.before.tag !== "cant" ? deltaWords(figs.missing, row.before.missing) : null} />
      {pack ? (
        <div className="ip-block">
          <PackDrawing pack={pack} />
          {pack.used ? <p className="ih-body">{pack.used}</p> : null}
        </div>
      ) : null}
      <ItemMoves row={row} week={week} />
      <p className="ip-src">
        Bought comes from invoices. Sold comes from orders. Left comes from the inventory
        {detail ? (detail.typed ? `: ${detail.typed}.` : ".") : <span className="ip-src__wait">: …</span>}
        {figs.rough ? " Some of what was bought rests on a bill not checked yet, so it is a rough figure." : ""}
      </p>
      {got && !got.ok ? (
        <p className="ih-status" data-tone="bad" role="status">
          {got.error} <Button variant="quiet" onClick={() => { setGot(null); setTries(tries + 1) }}>Try again</Button>
        </p>
      ) : null}
      <div className="ip-block">
        <p className="ih-cap">{row.name} at your other stores, their latest week</p>
        {detail ? (
          <div className="ip-others">
            {detail.others.map((o, i) => (
              <div key={o.store.id} className="ip-other" style={{ "--i": i } as CSSProperties}>
                <b><StoreSquare accent={o.store.accent} />{o.store.name}</b>
                {o.figs ? <OtherWeek figs={o.figs} noun={noun} label={o.label} /> : <span className="ih-body">No week to show yet</span>}
              </div>
            ))}
            {detail.others.length === 0 ? <span className="ih-body">No other store.</span> : null}
          </div>
        ) : got ? null : (
          <div className="ip-others"><span className="ih-sk ih-sk--block" /></div>
        )}
      </div>
      <div className="ip-block">
        <p className="ih-cap">{row.name} week by week</p>
        {detail ? <Weeks weeks={detail.weeks} openWeek={weekId} /> : got ? null : <span className="ih-sk ih-sk--block" />}
      </div>
    </div>
  )
}

function OtherWeek({ figs, noun, label }: { figs: PlainFigures; noun: string; label: string | null }) {
  return (
    <>
      <StackBar shares={barShares(figs)} figs={figs} unit={noun} small />
      <span className="ih-body">
        {figs.missing !== null && figs.had !== null ? <>Missing <b data-tag={figs.tag}>{num(figs.missing)}</b> of {num(figs.had)}</> : figs.reason}
      </span>
      <span className="ip-other__foot"><PlainPill status={figs.tag} />{label ? <span className="ih-body">{label}</span> : null}</span>
    </>
  )
}

const show = (n: number | null) => (n === null ? "not known" : num(n))

/** "360 moved out · 72 moved in", for a week with moves between stores. */
function movedWords(f: PlainFigures): string | null {
  const parts = [f.movedOut ? `${num(f.movedOut)} moved out` : null, f.movedIn ? `${num(f.movedIn)} moved in` : null].filter(Boolean)
  return parts.length > 0 ? parts.join(" · ") : null
}

/** The sum as boxes, arriving in the order it is done; the answer lands last. A move is its own box, by store. */
function Sum({ figs, moves, delta }: { figs: PlainFigures; moves: ReadonlyArray<PlainMove>; delta: ReturnType<typeof deltaWords> }) {
  const moved = moveSums(moves)
  const box = (n: number | null, words: string, i: number, k?: string, accent?: string) => (
    <span className="ip-box" data-k={k} style={{ "--i": i } as CSSProperties}>
      <b>{show(n)}</b>
      <span className="ip-box__k">{accent ? <StoreSquare accent={accent} /> : null}{words}</span>
    </span>
  )
  const sign = (s: string, i: number) => <span className="ip-sign" aria-hidden="true" style={{ "--i": i } as CSSProperties}>{s}</span>
  return (
    <div className="ip-sum" role="group" aria-label="How it adds up">
      {box(figs.start, "on the shelf last time", 0)}
      {sign("+", 1)}
      {box(figs.bought, "bought", 2)}
      {moved.map((m) => (
        <span key={`${m.dir}:${m.store.id}`} className="ip-sum__move">
          {sign(m.dir === "in" ? "+" : "−", 2)}
          {box(m.qty, m.dir === "in" ? `came from ${m.store.name}` : `moved to ${m.store.name}`, 2, "move", m.store.accent)}
        </span>
      ))}
      {sign("−", 3)}
      {box(figs.sold, "sold", 4)}
      {figs.logged > 0 ? <>{sign("−", 5)}{box(figs.logged, "logged as thrown out", 6)}</> : null}
      {sign("−", 7)}
      {box(figs.left, "left now", 8)}
      {sign("=", 9)}
      {figs.extra !== null ? box(figs.extra, "more on the shelf than expected", 10, "extra") : box(figs.missing, "missing", 10, "missing")}
      {figs.dollars !== null && figs.dollars >= 1 || delta ? (
        <span className="ip-sum__after">
          {figs.dollars !== null && figs.dollars >= 1 ? <span className="ip-sum__cost">about {usdWords(figs.dollars)}</span> : null}
          {delta ? <span className="ip-delta" data-dir={delta.dir}>{delta.words}</span> : null}
        </span>
      ) : null}
    </div>
  )
}

/** The item's weeks, newest first: bought, sold, left, missing with a small bar, and who took the inventory. */
function Weeks({ weeks, openWeek }: { weeks: ItemDetail["weeks"]; openWeek: string }) {
  if (weeks.length === 0) return <p className="ih-body">No week to show yet.</p>
  const most = Math.max(1, ...weeks.map((w) => w.figs.missing ?? 0))
  return (
    <div className="ip-weeks" role="table" aria-label="Week by week">
      <div className="ip-weeks__row ip-weeks__head" role="row">
        <span role="columnheader">Week</span>
        <span role="columnheader">Bought</span>
        <span role="columnheader">Sold</span>
        <span role="columnheader">Left</span>
        <span role="columnheader">Missing</span>
        <span role="columnheader">Done by</span>
      </div>
      {weeks.map((w, i) => (
        <div key={w.countId} className="ip-weeks__row" role="row" data-current={w.countId === openWeek ? "" : undefined}>
          <span role="cell" className="ip-weeks__wk">
            {w.label}
            {movedWords(w.figs) ? <small className="ip-weeks__moved">{movedWords(w.figs)}</small> : null}
          </span>
          <span role="cell" data-label="Bought">{show(w.figs.bought)}</span>
          <span role="cell" data-label="Sold">{show(w.figs.sold)}</span>
          <span role="cell" data-label="Left">{show(w.figs.left)}</span>
          <span role="cell" data-label="Missing" className="ip-weeks__miss" data-tag={w.figs.tag}>
            {show(w.figs.missing)}
            <i style={{ width: `${Math.max(4, ((w.figs.missing ?? 0) / most) * 100)}%`, "--i": i } as CSSProperties} aria-hidden="true" />
          </span>
          <span role="cell" data-label="Done by">{w.by ?? "Not known"}{w.late ? " · late" : ""}</span>
        </div>
      ))}
    </div>
  )
}
