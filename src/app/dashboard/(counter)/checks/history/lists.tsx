"use client"

import { Fragment, useState, type ReactNode } from "react"
import { Button } from "@/components/counter/ui"
import {
  addMonths, dayShort, dayLong, kindName, monthName, pickKey, pickOf, problemsOf, storeOf, weekGroup, weekdayShort,
  type FixRow, type HistoryCell, type HistoryMonth, type Hit, type Pick,
} from "@/lib/checks/history-view"
import { Icon, PickRow, Ring } from "../kit"

const TOP = 8
const TOP_FIX = 3

export const toneClass = (c: HistoryCell) => (c.tone === "bad" ? "ckk-bad" : c.tone === "warn" ? "ckk-warn" : "")

export function CellRing({ cell, size }: { cell: HistoryCell; size?: number }) {
  // Nothing was due: no "0", which would read as nothing done.
  if (cell.tone === "rest" && cell.done === 0) return <span className="ckh-off" style={size ? { width: size, height: size } : undefined} aria-hidden />
  return <Ring done={cell.done} total={cell.total} tone={cell.tone === "bad" ? "bad" : cell.tone === "warn" ? "warn" : undefined} size={size} />
}

/** Fetches what a press would open as soon as a pointer is over it or a finger lands. */
export function Reach({ on, children }: { on: () => void; children: ReactNode }) {
  return (
    <div onPointerEnter={on} onPointerDown={on} onFocus={on}>
      {children}
    </div>
  )
}

const DateLead = ({ day }: { day: string }) => (
  <span className="ckh-date">
    <b>{Number(day.slice(8))}</b>
    {weekdayShort(day)}
  </span>
)

const RANK: Partial<Record<HistoryCell["tone"], number>> = { bad: 0, warn: 1 }

/** The picked day's checks, under the calendar on a phone: what went wrong on top. */
export function DayChecks({ m, day, cells, onPick, onReach }: { m: HistoryMonth; day: string; cells: HistoryCell[]; onPick: (p: Pick) => void; onReach: (c: HistoryCell) => void }) {
  return (
    <div className="ckh-six">
      <h3 className="ckk-h">{dayLong(day)}</h3>
      {cells.toSorted((a, b) => (RANK[a.tone] ?? 2) - (RANK[b.tone] ?? 2)).map((c, i) => (
        <Reach key={`${c.s}${c.kind}${day}`} on={() => onReach(c)}>
          <PickRow
            index={i}
            lead={<CellRing cell={c} />}
            title={`${storeOf(m, c)} · ${kindName(c.kind)}`}
            sub={<span className={toneClass(c)}>{rowLine(c)}</span>}
            onClick={() => onPick(pickOf(m, c))}
          />
        </Reach>
      ))}
    </div>
  )
}

function rowLine(c: HistoryCell): string {
  if (c.tone === "open") return `Open now, ${c.done} of ${c.total} done`
  if (c.tone === "good" || c.tone === "rest" || c.tone === "next") return c.how
  return `${c.word}. ${c.how}`
}

/** What is still to fix, then everything late, missed or unfinished, newest first. */
export function Problems({ m, cells, fixes, picked, onPick, onReach, onFix, onNote, onMonth }: {
  m: HistoryMonth
  cells: HistoryCell[]
  fixes: FixRow[]
  picked: Pick | null
  onPick: (p: Pick) => void
  onReach: (c: HistoryCell) => void
  onFix: (row: FixRow) => void
  onNote: (row: FixRow) => void
  onMonth: (month: string) => void
}) {
  const [all, setAll] = useState(false)
  const [allFixes, setAllFixes] = useState(false)
  const list = problemsOf(cells)
  const shown = all ? list : list.slice(0, TOP)
  const back = addMonths(m.month, -1)
  return (
    <div className="ckh-list">
      {fixes.length > 0 && (
        <>
          <h3 className="ckk-h">Still to fix</h3>
          {(allFixes ? fixes : fixes.slice(0, TOP_FIX)).map((f) => (
            <div key={f.latest.id} className="ckh-fix ckk-in">
              <button type="button" onClick={() => onNote(f)}>
                <b>{f.note}</b>
                <small>
                  {m.stores.find((s) => s.id === f.latest.storeId)?.name}, {f.latest.by} wrote it {dayShort(f.latest.day)}
                  {f.ids.length > 1 ? `. Written ${f.ids.length} times` : ""}
                </small>
              </button>
              <Button onClick={() => onFix(f)} aria-label={`Fixed: ${f.note}`}>
                <Icon name="ok" size={14} /> Fixed
              </Button>
            </div>
          ))}
          {!allFixes && fixes.length > TOP_FIX && <More onClick={() => setAllFixes(true)}>Show all {fixes.length} to fix</More>}
        </>
      )}
      {shown.map((c, i) => {
        const group = weekGroup(c.day, m)
        const p = pickOf(m, c)
        return (
          <Fragment key={pickKey(p)}>
            {(i === 0 || weekGroup(shown[i - 1].day, m) !== group) && <h3 className="ckk-h">{group}</h3>}
            <Reach on={() => onReach(c)}>
              <PickRow
                index={i}
                lead={<DateLead day={c.day} />}
                title={`${storeOf(m, c)} · ${kindName(c.kind)}`}
                sub={<span className="ckh-two">{c.missed ? c.missed.join(", ") : c.how}</span>}
                end={<span className={toneClass(c)}>{c.word}</span>}
                current={picked !== null && pickKey(picked) === pickKey(p)}
                onClick={() => onPick(p)}
              />
            </Reach>
          </Fragment>
        )
      })}
      {list.length === 0 && <p className="ckh-none">Nothing went wrong in {monthName(m.month)}.</p>}
      {!all && list.length > TOP && <More onClick={() => setAll(true)}>Show all {list.length}</More>}
      {(all || list.length <= TOP) && back >= m.firstMonth && <More onClick={() => onMonth(back)}>See {monthName(back)}</More>}
    </div>
  )
}

function More({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <div className="ckh-more">
      <Button onClick={onClick}>{children}</Button>
    </div>
  )
}

/** The words that matched, marked. */
function Marked({ text, query }: { text: string; query: string }) {
  const i = text.toLowerCase().indexOf(query.toLowerCase())
  if (i < 0) return text
  return (
    <>
      {text.slice(0, i)}
      <mark>{text.slice(i, i + query.length)}</mark>
      {text.slice(i + query.length)}
    </>
  )
}

const MOST = 60

export function Found({ m, hits, query, failed, picked, onHit, onReach, onRetry, onMonth }: {
  m: HistoryMonth
  /** Null while the month's words are read. */
  hits: Hit[] | null
  query: string
  failed: boolean
  picked: Pick | null
  onHit: (h: Hit) => void
  onReach: (p: Pick) => void
  onRetry: () => void
  onMonth: (month: string) => void
}) {
  const [all, setAll] = useState(false)
  const q = query.trim()
  const month = monthName(m.month)
  const back = addMonths(m.month, -1)
  if (failed) return <TryAgain onRetry={onRetry}>The search did not load.</TryAgain>
  const title = q.length < 2 ? "Keep typing" : hits === null ? "Looking" : hits.length === 0 ? `Nothing found in ${month}` : `${hits.length > MOST ? `${MOST}+` : hits.length} found in ${month}`
  const list = q.length < 2 ? [] : (hits ?? []).slice(0, all ? MOST : TOP)
  return (
    <div className="ckh-list">
      <h3 className="ckk-h" aria-live="polite">
        {title}
      </h3>
      {list.map((h, i) => (
        <Reach key={`${pickKey(h.pick)}|${h.item}|${h.what}|${i}`} on={() => onReach(h.pick)}>
          <PickRow
            index={i}
            lead={<DateLead day={h.pick.day} />}
            title={<Marked text={h.text} query={q} />}
            sub={
              <>
                {m.stores.find((s) => s.id === h.pick.storeId)?.name} · {kindName(h.pick.kind)} ·{" "}
                <span className={h.bad ? "ckk-bad" : ""}>
                  <Marked text={h.what} query={q} />
                </span>
              </>
            }
            current={picked !== null && pickKey(picked) === pickKey(h.pick)}
            onClick={() => onHit(h)}
          />
        </Reach>
      ))}
      {!all && (hits?.length ?? 0) > TOP && q.length >= 2 && <More onClick={() => setAll(true)}>Show {hits!.length > MOST ? `the first ${MOST}` : `all ${hits!.length}`}</More>}
      {hits !== null && q.length >= 2 && back >= m.firstMonth && <More onClick={() => onMonth(back)}>Look in {monthName(back)}</More>}
    </div>
  )
}

export function TryAgain({ children, onRetry }: { children: ReactNode; onRetry: () => void }) {
  return (
    <div className="ckh-fail" role="alert">
      <p>{children}</p>
      <Button onClick={onRetry}>Try again</Button>
    </div>
  )
}
