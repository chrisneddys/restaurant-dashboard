"use client"

import { useEffect, useState, type CSSProperties } from "react"
import { openItem, type Loaded } from "@/lib/counter/actions/inventory-plain"
import type { ItemDetail, PlainRow, PlainWeek } from "@/lib/counter/adapters/inventory-plain"
import type { BoardStore } from "@/lib/counter/inventory-board"
import { deltaWords, num, qtyWords } from "@/lib/counter/inventory-plain"
import { packBreakdown } from "@/lib/counter/pack-breakdown"
import { itemSay, sumParts, type StripWeekData, type ThisWeek, type WeekStores } from "@/lib/counter/this-week"
import { useInv } from "../inventory-ui"
import { Acts, Btn, BtnLink, Columns, Fact, ListHead, Split, StoreBadge, figureParts, resultWords } from "../kit/bits"
import { Photo } from "../photo"
import { PackDrawing } from "../unit-drawings"
import { Checks } from "./checks"
import { ItemMoves } from "./moves-tab"

const FAILED = "This did not load. Try again."

/**
 * What opening an item read, held against the week object: a move, an answer
 * or Refresh hands the page a new week, and nothing outlives the figures it
 * was read beside.
 */
const READ = new WeakMap<PlainWeek, Map<string, ItemDetail>>()

function useDetail(mine: PlainWeek, id: string) {
  const [got, setGot] = useState<{ week: PlainWeek; r: Loaded<ItemDetail> } | null>(null)
  const [tries, setTries] = useState(0)
  const kept = READ.get(mine)?.get(id) ?? null
  useEffect(() => {
    if (READ.get(mine)?.has(id)) return
    let live = true
    void openItem({ storeId: mine.storeId, ingredientId: id, week: mine.countId })
      .catch((): Loaded<ItemDetail> => ({ ok: false, error: FAILED }))
      .then((r) => {
        if (r.ok) {
          const of = READ.get(mine) ?? new Map<string, ItemDetail>()
          READ.set(mine, of.set(id, r.data))
        }
        if (live) setGot({ week: mine, r })
      })
    return () => {
      live = false
    }
  }, [mine, id, tries])
  const now = kept ?? (got?.week === mine && got.r.ok ? got.r.data : null)
  return {
    /** Read for this very week; null while it loads. */
    now,
    /** The item's weeks from the last read, so its columns stay while another week loads. */
    weeks: (now ?? (got?.r.ok ? got.r.data : null))?.weeks ?? null,
    error: !now && got?.week === mine && !got.r.ok ? got.r.error : null,
    again: () => { setGot(null); setTries((n) => n + 1) },
  }
}

export type ItemProps = {
  row: PlainRow
  mine: PlainWeek
  rows: WeekStores
  data: ThisWeek
  week: StripWeekData
  store: BoardStore
  single: boolean
  onWeek: (key: string) => void
  onSheet: () => void
}

/** An item opened inside the store's card: what happened to it, the sum, what to check, its weeks and the other stores. */
export function ItemView(p: ItemProps) {
  const { row, mine, rows, data, week, store, single, onWeek, onSheet } = p
  const to = useInv()
  const detail = useDetail(mine, row.id)
  const { figs, unit } = row
  const { say, tone } = itemSay(row, store.name)
  const sum = sumParts(row)
  const known = sum.some((s) => s.value !== null)
  const delta = row.before && figs.tag !== "cant" && row.before.tag !== "cant" ? deltaWords(figs.missing, row.before.missing) : null
  const pack = packBreakdown({ rawName: row.rawName, unit, boxes: row.boxes, trimNote: detail.now?.trimNote ?? null, sold: figs.sold })
  const others = data.stores.filter((s) => s.id !== store.id)
  const cap = (n: number | null) => (n === null ? "?" : num(n))

  return (
    <>
      <div className="invw-top">
        <Photo rawName={row.rawName} name={row.name} ingredientId={row.id} hasPhoto={row.hasPhoto} lg />
        <p>{say.map((s, i) => <span key={i}>{i > 0 ? " " : null}{s.strong ? <b data-tone={tone ?? undefined}>{s.text}</b> : s.text}</span>)}</p>
      </div>
      {figs.tag === "cant" ? <Acts><BtnLink go href={to("/dashboard/count/setup", { item: row.id })}>Open it in Items</BtnLink></Acts> : null}
      {known ? (
        <ol className="invw-sum" aria-label="How it adds up" style={{ "--n": sum.length } as CSSProperties}>
          {sum.map((s, i) => (
            <li key={s.key} data-sign={s.sign || undefined} data-end={s.key === "end" ? s.tone ?? "" : undefined} style={{ "--d": i } as CSSProperties}>
              <b aria-label={s.value === null ? "Not known" : undefined}>{cap(s.value)}</b><small>{s.label}</small>
            </li>
          ))}
        </ol>
      ) : null}
      {figs.tag === "cant" ? null : <Split big parts={figureParts(figs)} />}
      {delta ? <p className="invw-note">{delta.words}</p> : null}

      <Checks {...p} typed={detail.now?.typed ?? null} loading={!detail.now && !detail.error} onSheet={onSheet} />
      <ItemMoves row={row} week={mine} />

      {pack ? (
        <>
          <ListHead>How a pack breaks down</ListHead>
          <PackDrawing pack={pack} />
          {pack.used ? <p className="invw-note">{pack.used}</p> : null}
        </>
      ) : null}

      <ListHead aside="Tap a week">Missing each week</ListHead>
      {detail.weeks ? <ItemWeeks weeks={detail.weeks} data={data} store={store.id} row={row} week={week.key} single={single} onWeek={onWeek} />
        : detail.error ? <div role="alert"><p className="invw-note">{detail.error}</p><Acts><Btn onClick={detail.again}>Try again</Btn></Acts></div>
        : <div className="invw-hold" role="status"><span className="sr-only">Loading</span></div>}

      {others.length > 0 ? <ListHead aside="Same week">The other stores</ListHead> : null}
      {others.map((s, i) => {
        const r = rows[s.id]?.rows.find((x) => x.id === row.id)
        const cell = week.cells[s.id]
        const badge = <StoreBadge store={s} size={34} />
        if (!r) return <Fact key={s.id} d={i} lead={badge} title={s.name} sub={cell.kind === "none" ? "Not counted that week" : cell.kind === "open" ? "Not sent in yet" : cell.kind === "first" ? "Its first inventory, so nothing to compare yet" : "Nothing for this item"} />
        const w = resultWords(r)
        const f = r.figs
        return <Fact key={s.id} d={i} lead={badge} title={s.name} sub={f.tag === "cant" ? w.small : `Sold ${cap(f.sold)}, ${cap(f.left)} left`} end={<span data-tone={w.tone}>{w.big}</span>} />
      })}
    </>
  )
}

/** A column per week of the strip that was judged; the picked one is outlined, a tap goes to that week. */
function ItemWeeks({ weeks, data, store, row, week, single, onWeek }: { weeks: ItemDetail["weeks"]; data: ThisWeek; store: string; row: PlainRow; week: string; single: boolean; onWeek: (key: string) => void }) {
  const items = data.weeks.flatMap((w) => {
    const c = w.cells[store]
    const label = single ? w.end.split(" ")[1] : w.end
    if (c.kind === "open") return []
    const f = c.kind === "done" ? weeks.find((x) => x.countId === c.countId)?.figs : undefined
    const off = c.kind === "none" ? "Not counted" : c.kind === "first" ? "First one" : !f || f.missing === null ? "Can\u2019t tell" : undefined
    const missing = f?.missing ?? 0
    return [{
      key: w.key, label, value: missing, off, tone: f?.tag === "missing" ? "bad" as const : undefined,
      aria: `Week ending ${w.end}, ${off ? off.toLowerCase() : `${row.unit ? qtyWords(missing, row.unit) : num(missing)} missing`}`,
    }]
  })
  return <Columns items={items} picked={week} onPick={onWeek} />
}
