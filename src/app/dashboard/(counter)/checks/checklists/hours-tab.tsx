"use client"

import { useEffect, useEffectEvent, useState, type CSSProperties, type JSX } from "react"
import { Tabs } from "@/components/counter/ui/tabs"
import type { EditorTemplate } from "@/lib/counter/adapters/checks-checklists"
import { Icon } from "../kit"
import {
  dayNames,
  fromTime,
  holiday,
  label12,
  lateFrom,
  nextHoliday,
  setHoliday,
  setTime,
  STEP,
  timeOf,
  toggleLate,
  toTime,
  WEEK,
  withLate,
  type HolidayId,
  type HolidayMode,
  type Late,
  type TimeId,
} from "./hours-model"
import { Glyph } from "./task-ui"

const HOLIDAYS: ReadonlyArray<readonly [HolidayId, string]> = [["thanksgiving", "Thanksgiving"], ["christmas", "Christmas"]]

/**
 * When crew see this check, when they can submit it and when it closes: drawn
 * as bars, then set with a box and 15 minute buttons, the nights that close
 * later, and the two holidays.
 */
export function HoursTab({ template: t, today, phone, onEdit }: { template: EditorTemplate; today: string; phone: boolean; onEdit: (fn: (t: EditorTemplate) => EditorTemplate) => void }) {
  const [held, setHeld] = useState<Late>(() => lateFrom(t))
  const [each, setEach] = useState(false)
  // An Undo or a copy can change the nights under this tab: then what is saved wins.
  const late = String(withLate(t, held).dueByWeekday) === String(t.dueByWeekday) ? held : lateFrom(t)
  const night = t.kind === "EVENING"
  const lateDays = WEEK.filter(([, d]) => late[d] !== undefined)

  const change = (id: TimeId, v: number, typed: boolean) => {
    setHeld(setTime(t, late, id, v, typed).late)
    onEdit((now) => setTime(now, late, id, v, typed).t)
  }
  const pickDay = (day: number) => {
    const next = toggleLate(t, late, day)
    setHeld(next)
    onEdit((now) => withLate(now, next))
  }
  const box = (id: TimeId, label: string) => <TimeBox key={id} label={label} min={timeOf(t, late, id)} onChange={(v, typed) => change(id, v, typed)} />

  return (
    <div className="cle-hours">
      <DayBars t={t} late={late} />
      <div className="cle-3">
        {box("see", "Crew see it from")}
        {box("from", "Crew can submit from")}
        {box("close", "Closes itself at")}
      </div>
      <p className="cle-say">
        Anything not ticked by {label12(t.dueAtMin)} counts as missed.{t.dueAtMin >= 1440 ? " After midnight still counts for the night before." : ""}
      </p>

      <h4>{night ? "Nights" : "Days"} it closes later</h4>
      <div className="cle-days" role="group" aria-label={`${night ? "Nights" : "Days"} it closes later`}>
        {WEEK.map(([name, d]) => (
          <button key={d} type="button" aria-pressed={late[d] !== undefined} onClick={() => pickDay(d)}>
            <b>{name}</b>
            <small>{phone ? label12(late[d] ?? t.dueAtMin).replace(":00", "").replace(/(:\d\d) .m/, "$1") : label12(late[d] ?? t.dueAtMin)}</small>
          </button>
        ))}
      </div>
      {lateDays.length > 0 && (
        <div className="cle-late ckk-in">
          {each && lateDays.length > 1
            ? lateDays.map(([name, d]) => box(`late${d}`, `${name} closes at`))
            : box("late", `${dayNames(lateDays.map(([, d]) => d))} ${lateDays.length > 1 ? "close" : "closes"} at`)}
          {lateDays.length > 1 && (
            <button type="button" className="cle-link" onClick={() => {
                // One time again: every picked night takes the first one's.
                if (each) change("late", timeOf(t, late, "late"), false)
                setEach(!each)
              }}>
              {each ? "Use one time" : "Set each on its own"}
            </button>
          )}
        </div>
      )}

      <h4>Holidays</h4>
      {HOLIDAYS.map(([id, name]) => {
        const { mode } = holiday(t, id)
        return (
          <div key={id} className="cle-ho">
            <span>
              <b>{name}</b>
              <small>{nextHoliday(id, today)}</small>
            </span>
            <Tabs
              label={name}
              active={mode}
              onSelect={(m) => onEdit((now) => setHoliday(now, id, m as HolidayMode))}
              items={[
                { key: "usual", label: "Usual hours" },
                { key: "hours", label: phone ? "Different" : "Different hours" },
                { key: "off", label: "Off" },
              ]}
            />
            {mode === "hours" && (
              <div className="cle-late ckk-in">
                {box(`${id}.open`, "Crew see and submit from")}
                {box(`${id}.close`, "Closes itself at")}
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

/** A time to type or pick, with 15 minutes earlier and later beside it. A typed time counts once the typing stops, so half a time never moves the others. */
function TimeBox({ label, min, onChange }: { label: string; min: number; onChange: (v: number, typed: boolean) => void }) {
  const [typing, setTyping] = useState<string | null>(null)
  const commit = () => {
    const v = typing === null ? null : fromTime(typing)
    setTyping(null)
    if (v !== null && v !== min % 1440) onChange(v, true)
  }
  const settle = useEffectEvent(commit)
  useEffect(() => {
    if (typing === null) return
    const t = setTimeout(() => settle(), 900)
    return () => clearTimeout(t)
  }, [typing])
  return (
    <div className="cle-tm">
      <span>{label}</span>
      <div>
        <button type="button" aria-label={`${label}, 15 minutes earlier`} onClick={() => onChange(min - STEP, false)}>
          <Glyph name="minus" size={19} />
        </button>
        <input
          type="time"
          aria-label={label}
          value={typing ?? toTime(min)}
          onChange={(e) => setTyping(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") commit()
          }}
        />
        <button type="button" aria-label={`${label}, 15 minutes later`} onClick={() => onChange(min + STEP, false)}>
          <Icon name="plus" size={19} />
        </button>
      </div>
    </div>
  )
}

/** The day as bars: yellow while crew can tick, green while they can submit. */
function DayBars({ t, late }: { t: EditorTemplate; late: Late }) {
  const night = t.kind === "EVENING"
  const own = HOLIDAYS.map(([id, name]) => ({ id, name, ...holiday(t, id) })).filter((h) => h.mode !== "usual")
  const open = own.filter((h) => h.mode === "hours")
  const lates = [...new Set(Object.values(late))].sort((a, b) => a - b)
  const from = Math.min(night ? 990 : 480, t.opensAtMin - 30, ...open.map((h) => h.open - 30))
  const to = Math.max(night ? 1650 : 1080, ...[t.dueAtMin, ...lates, ...open.map((h) => h.close)].map((m) => m + 30))
  const at = (m: number) => (m - from) / (to - from)
  const span = (a: number, b: number): CSSProperties => ({ transform: `translateX(${at(a) * 100}%) scaleX(${Math.max(0, at(b) - at(a))})` })
  const bar = (key: string, name: string, see: number, submit: number, close: number | null): JSX.Element => (
    <div key={key} className="cle-b ckk-in">
      <span>{name}</span>
      <div className="cle-b__tk">
        {close !== null && (
          <>
            <i style={span(see, close)} />
            <i data-tone="good" style={span(submit, close)} />
          </>
        )}
      </div>
      <b>{close === null ? "Off" : label12(close)}</b>
    </div>
  )
  // Two times close together would print over each other: they turn away from one another.
  const tight = at(t.submitFromMin) - at(t.opensAtMin) < 0.3
  const same = t.submitFromMin === t.opensAtMin
  const usual = lates.length > 0 ? (night ? "Most nights" : "Most days") : night ? "Every night" : "Every day"
  return (
    <div className="cle-day" role="img" aria-label={`Crew see it from ${label12(t.opensAtMin)} and submit from ${label12(t.submitFromMin)} to ${label12(t.dueAtMin)}`}>
      <div className="cle-b cle-b--ax">
        <span />
        <div>
          {!same && (
            <u style={{ transform: `translateX(${at(t.opensAtMin) * 100}%)` }}>
              <em data-side={tight ? "left" : undefined}>{label12(t.opensAtMin)}</em>
            </u>
          )}
          <u style={{ transform: `translateX(${at(t.submitFromMin) * 100}%)` }}>
            <em data-side={tight && !same && at(t.submitFromMin) < 0.7 ? "right" : undefined}>{label12(t.submitFromMin)}</em>
          </u>
        </div>
        <b>Closes</b>
      </div>
      {bar("usual", usual, t.opensAtMin, t.submitFromMin, t.dueAtMin)}
      {lates.map((m, i) => bar(`late${i}`, dayNames(WEEK.filter(([, d]) => late[d] === m).map(([, d]) => d)), t.opensAtMin, t.submitFromMin, m))}
      {own.map((h) => bar(h.id, h.name, h.open, h.open, h.mode === "off" ? null : h.close))}
      <div className="cle-key">
        <span>
          <i />
          Crew can tick tasks
        </span>
        <span>
          <i data-tone="good" />
          Crew can submit
        </span>
      </div>
    </div>
  )
}
