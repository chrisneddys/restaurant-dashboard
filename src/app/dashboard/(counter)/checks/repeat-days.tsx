"use client"

import "@/styles/counter-checks-repeat.css"

import { ordinal, REPEAT_WEEK, type RepeatDays } from "@/lib/checks/repeats"
import { weekdayOf } from "@/lib/checks/time"

/** Something to save: at least one day of the week, or a day of the month. */
export const daysPicked = (d: RepeatDays) => d.monthDay !== null || d.weekdays.length > 0

/**
 * When a task is on the list: once (only where `once` is offered), on certain
 * days of the week, or monthly. `day` is the check it would start with, so the
 * first pick is already that day.
 */
export function RepeatPick({ value, day, once = false, onChange }: { value: RepeatDays | null; day: string; once?: boolean; onChange: (v: RepeatDays | null) => void }) {
  const how = value === null ? "once" : value.monthDay === null ? "week" : "month"
  const ways = [
    ...(once ? [{ key: "once", text: "Just once", pick: null }] : []),
    { key: "week", text: "Certain days", pick: { weekdays: [weekdayOf(day)], monthDay: null } },
    { key: "month", text: "Monthly", pick: { weekdays: [], monthDay: Number(day.slice(8)) } },
  ]
  return (
    <div className="ckr">
      <div className="ckr-how" role="radiogroup" aria-label="How often">
        {ways.map((w) => (
          <button key={w.key} type="button" role="radio" aria-checked={how === w.key} onClick={() => how !== w.key && onChange(w.pick)}>
            {w.text}
          </button>
        ))}
      </div>
      {value && how === "week" && (
        <div className="ckr-days" role="group" aria-label="Which days">
          {REPEAT_WEEK.map(([name, d]) => {
            const on = value.weekdays.includes(d)
            return (
              <button key={d} type="button" aria-pressed={on} onClick={() => onChange({ weekdays: on ? value.weekdays.filter((x) => x !== d) : [...value.weekdays, d], monthDay: null })}>
                {name}
              </button>
            )
          })}
        </div>
      )}
      {value && how === "month" && (
        <label className="ckr-month">
          On the
          <select value={value.monthDay ?? 1} onChange={(e) => onChange({ weekdays: [], monthDay: Number(e.target.value) })}>
            {Array.from({ length: 31 }, (_, i) => (
              <option key={i} value={i + 1}>
                {i === 30 ? "last day of the month" : ordinal(i + 1)}
              </option>
            ))}
          </select>
        </label>
      )}
    </div>
  )
}
