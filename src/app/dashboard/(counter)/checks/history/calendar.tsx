"use client"

import type { CSSProperties, KeyboardEvent } from "react"
import { addMonths, dayLong, dayMark, monthDays, monthLong, monthName, type HistoryCell } from "@/lib/checks/history-view"
import { addDays, weekdayOf } from "@/lib/checks/time"
import { Icon } from "../kit"

const HEADS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
const STEP: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }

/** The month's name between its arrows. */
export function MonthHead({ month, first, last, onMonth, onReach }: { month: string; first: string; last: string; onMonth: (m: string) => void; onReach: (m: string) => void }) {
  const arrow = (to: string, off: boolean, icon: "left" | "right") => (
    <button type="button" className="ckh-ic" aria-label={monthName(to)} disabled={off} onPointerEnter={() => !off && onReach(to)} onPointerDown={() => !off && onReach(to)} onFocus={() => !off && onReach(to)} onClick={() => onMonth(to)}>
      <Icon name={icon} />
    </button>
  )
  return (
    <div className="ckh-month">
      {arrow(addMonths(month, -1), month <= first, "left")}
      <b aria-live="polite">{monthLong(month)}</b>
      {arrow(addMonths(month, 1), month >= last, "right")}
    </div>
  )
}

/**
 * A month at a glance: each day says how its checks went over the stores on
 * show. The days are drawn at once; their colours arrive with the month. The
 * arrow keys move between days.
 */
export function Calendar({ month, today, cells, picked, onDay, onReach }: {
  month: string
  today: string
  /** Null while another month is read. */
  cells: HistoryCell[] | null
  picked: string | null
  onDay: (day: string) => void
  onReach: (day: string) => void
}) {
  const lead = weekdayOf(`${month}-01`)
  const at = picked ? lead + Number(picked.slice(8)) - 1 : -1
  const byDay = new Map<string, HistoryCell[]>()
  for (const c of cells ?? []) byDay.set(c.day, [...(byDay.get(c.day) ?? []), c])
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const by = STEP[e.key]
    const from = (e.target as HTMLElement).dataset?.day
    if (!by || !from) return
    const next = e.currentTarget.querySelector<HTMLButtonElement>(`button[data-day="${addDays(from, by)}"]:not(:disabled)`)
    if (!next) return
    e.preventDefault()
    next.focus({ preventScroll: true })
    onDay(addDays(from, by))
  }
  return (
    <div className="ckh-grid" role="group" aria-label={monthLong(month)} onKeyDown={onKey}>
      {HEADS.map((d) => (
        <span key={d} className="ckh-wd" aria-hidden>
          {d}
        </span>
      ))}
      {Array.from({ length: lead }, (_, i) => (
        <span key={`x${i}`} />
      ))}
      {monthDays(month).map((day, i) => {
        const mark = dayMark(byDay.get(day) ?? [])
        const n = Number(day.slice(8))
        const says = mark ? mark.word || (mark.tone === "good" ? "all done" : "nothing due") : ""
        const live = mark !== null && day <= today
        return (
          <button
            key={day}
            type="button"
            data-day={day}
            className={`ckh-day${mark ? ` is-${mark.tone}` : " is-none"}`}
            style={{ "--i": Math.floor((lead + i) / 7) } as CSSProperties}
            aria-pressed={picked === day}
            aria-label={says ? `${dayLong(day)}, ${says}` : dayLong(day)}
            disabled={!live}
            onPointerEnter={() => live && onReach(day)}
            onPointerDown={() => live && onReach(day)}
            onClick={() => onDay(day)}
          >
            <b>{n}</b>
            {mark?.tone === "good" ? <Icon name="ok" size={14} /> : mark?.word ? <em>{mark.word}</em> : null}
          </button>
        )
      })}
      {at >= 0 && <i className="ckh-sel" style={{ "--c": at % 7, "--r": Math.floor(at / 7) } as CSSProperties} aria-hidden />}
    </div>
  )
}
