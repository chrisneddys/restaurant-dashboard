"use client"

import { useState } from "react"
import type { EditorTemplate } from "@/lib/counter/adapters/checks"
import { afterOpen, atOrAfter, fromTime, label12, toTime, WEEK } from "./draft"
import { Switch } from "./switch"

/**
 * Hours & days: when crew can see the check, when Submit opens, when it
 * closes itself, nights that close later, and Thanksgiving. Every control
 * and every rule is the old editor's, unchanged; only the layout is new
 * ("A normal day", then "Days that are different", each opened by Change).
 */
export function HoursTab({
  t,
  storeName,
  onEdit,
}: {
  t: EditorTemplate
  storeName: string
  onEdit: (fn: (t: EditorTemplate) => EditorTemplate) => void
}) {
  const [open, setOpen] = useState<"nights" | "thanksgiving" | null>(null)
  /** An hours edit on a copy that keeps the sections (and every row) as they are. */
  const up = (fn: (d: EditorTemplate) => void) =>
    onEdit((cur) => {
      const d = { ...cur, dueByWeekday: [...cur.dueByWeekday] }
      fn(d)
      return d
    })
  const reflow = (d: EditorTemplate) => {
    d.dueAtMin = afterOpen(d.dueAtMin % 1440, d.submitFromMin)
    d.dueByWeekday = d.dueByWeekday.map((x) => afterOpen(x % 1440, d.submitFromMin))
  }

  const span = 24 * 60
  const left = (min: number) => `${Math.min(100, Math.max(0, (min / (span + 6 * 60)) * 100))}%`
  const later = WEEK.filter(([, d]) => t.dueByWeekday.length === 7 && t.dueByWeekday[d] !== t.dueAtMin)
  const nightsNow =
    t.dueByWeekday.length !== 7 ? "Same every night" : later.length === 0 ? "Same every night, for now" : later.map(([l, d]) => `${l} ${label12(t.dueByWeekday[d])}`).join(" · ")
  const tgNow = t.thanksgivingOff ? `${t.label} doesn't run` : t.thanksgivingDueMin != null ? `${label12(t.thanksgivingOpensMin ?? t.opensAtMin)} – ${label12(t.thanksgivingDueMin)}` : "Usual hours"

  return (
    <div className="ckl-hours">
      <div className="ckl-box">
        <div className="ckl-runs">
          <Switch
            on={t.enabled}
            label={`${t.label} at ${storeName}: ${t.enabled ? "on" : "off"}`}
            onToggle={() => up((d) => void (d.enabled = !d.enabled))}
          />
          <div>
            <b>
              {t.label} {t.enabled ? "runs" : "is off"} at {storeName}
            </b>
            <p>
              {t.enabled
                ? "Switch off to stop it at this store only. The other check and other stores keep running."
                : "Crew can't start it and it never counts as missed or late. The list stays saved: switch it on to bring it back as it is."}
            </p>
          </div>
        </div>
      </div>

      <div className="ckl-box">
        <h3>A normal day</h3>
        <div className="ckl-times">
          <label className="ckl-time">
            <span>Crew can see it from</span>
            <input
              className="ck-input"
              type="time"
              value={toTime(t.opensAtMin)}
              onChange={(e) =>
                up((d) => {
                  const o = fromTime(e.target.value) + (d.opensAtMin >= 1440 ? 1440 : 0)
                  d.opensAtMin = o
                  d.submitFromMin = atOrAfter(d.submitFromMin % 1440, o)
                  reflow(d)
                })
              }
            />
          </label>
          <label className="ckl-time">
            <span>They can submit from</span>
            <input
              className="ck-input"
              type="time"
              value={toTime(t.submitFromMin)}
              onChange={(e) =>
                up((d) => {
                  d.submitFromMin = atOrAfter(fromTime(e.target.value), d.opensAtMin)
                  reflow(d)
                })
              }
            />
          </label>
          <label className="ckl-time">
            <span>It closes itself at</span>
            <input
              className="ck-input"
              type="time"
              value={toTime(t.dueAtMin)}
              onChange={(e) =>
                up((d) => {
                  const due = afterOpen(fromTime(e.target.value), d.submitFromMin)
                  // Nights that followed the usual time keep following it.
                  d.dueByWeekday = d.dueByWeekday.map((x) => (x === d.dueAtMin ? due : x))
                  d.dueAtMin = due
                })
              }
            />
          </label>
        </div>
        <div
          className="ck-timeline"
          role="img"
          aria-label={`Crew see it from ${label12(t.opensAtMin)}, submit ${label12(t.submitFromMin)} to ${label12(t.dueAtMin)}`}
        >
          <i className="g" style={{ left: left(t.opensAtMin), width: `calc(${left(t.submitFromMin)} - ${left(t.opensAtMin)})` }} />
          <i className="w" style={{ left: left(t.submitFromMin), width: `calc(${left(t.dueAtMin)} - ${left(t.submitFromMin)})` }} />
          <span style={{ left: left(t.opensAtMin) }}>{label12(t.opensAtMin)}</span>
          <span className="span-w" style={{ left: `calc((${left(t.submitFromMin)} + ${left(t.dueAtMin)}) / 2)` }}>
            {label12(t.submitFromMin)} – {label12(t.dueAtMin)}
          </span>
        </div>
        <p className="ckl-say">
          Crew tick tasks from {label12(t.opensAtMin)}, then send it between {label12(t.submitFromMin)} and {label12(t.dueAtMin)}
          {t.dueAtMin >= 1440 ? " (after midnight, still counted for the day it opened)" : ""}. Anything not ticked by{" "}
          {label12(t.dueAtMin)} counts as missed. All times are LA time.
        </p>
        <label className="ck-check">
          <input
            type="checkbox"
            checked={t.opensAtMin >= 1440}
            onChange={(e) =>
              up((d) => {
                const o = (d.opensAtMin % 1440) + (e.target.checked ? 1440 : 0)
                d.opensAtMin = o
                d.submitFromMin = atOrAfter(d.submitFromMin % 1440, o)
                reflow(d)
              })
            }
          />
          Opens after midnight. A 12:30 am open still counts for the night before, so Friday&apos;s close is Friday&apos;s check.
        </label>
      </div>

      <div className="ckl-box">
        <h3>Days that are different</h3>
        <div className="ckl-line">
          <span className="ckl-line__what">Nights it closes later</span>
          <span className="ckl-line__now">{nightsNow}</span>
          <button type="button" className="ck-link" aria-expanded={open === "nights"} onClick={() => setOpen((o) => (o === "nights" ? null : "nights"))}>
            {open === "nights" ? "Done" : "Change"}
          </button>
          {open === "nights" && (
            <div className="ckl-line__edit">
              <label className="ck-check">
                <input
                  type="checkbox"
                  checked={t.dueByWeekday.length === 7}
                  onChange={(e) => up((d) => void (d.dueByWeekday = e.target.checked ? Array(7).fill(d.dueAtMin) : []))}
                />
                It closes itself at a different time on some nights. For Night: 2:00 am after a 1 am close, 3:00 am after a 3 am close.
              </label>
              {t.dueByWeekday.length === 7 && (
                <div className="ck-days">
                  {WEEK.map(([label, day]) => (
                    <label className="ck-field" key={day}>
                      <span className="ck-mono">{label}</span>
                      <input
                        className="ck-input"
                        type="time"
                        aria-label={`Closes itself on ${label}`}
                        value={toTime(t.dueByWeekday[day])}
                        onChange={(e) => up((d) => void (d.dueByWeekday[day] = afterOpen(fromTime(e.target.value), d.submitFromMin)))}
                      />
                    </label>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
        <div className="ckl-line">
          <span className="ckl-line__what">Thanksgiving</span>
          <span className="ckl-line__now">{tgNow}</span>
          <button
            type="button"
            className="ck-link"
            aria-expanded={open === "thanksgiving"}
            onClick={() => setOpen((o) => (o === "thanksgiving" ? null : "thanksgiving"))}
          >
            {open === "thanksgiving" ? "Done" : "Change"}
          </button>
          {open === "thanksgiving" && (
            <div className="ckl-line__edit">
              <div className="ck-days">
                <label className="ck-field">
                  <span className="ck-mono">On Thanksgiving</span>
                  <select
                    className="ck-input"
                    aria-label={`${t.label} on Thanksgiving`}
                    value={t.thanksgivingOff ? "off" : t.thanksgivingDueMin != null ? "hours" : "usual"}
                    onChange={(e) =>
                      up((d) => {
                        const v = e.target.value
                        d.thanksgivingOff = v === "off"
                        if (v === "hours") {
                          d.thanksgivingOpensMin ??= 17 * 60
                          d.thanksgivingDueMin ??= 18 * 60
                        } else {
                          d.thanksgivingOpensMin = null
                          d.thanksgivingDueMin = null
                        }
                      })
                    }
                  >
                    <option value="usual">Usual hours</option>
                    <option value="hours">Different hours</option>
                    <option value="off">Off for the day</option>
                  </select>
                </label>
                {!t.thanksgivingOff && t.thanksgivingDueMin != null && (
                  <>
                    <label className="ck-field">
                      <span className="ck-mono">Crew can see and submit from</span>
                      <input
                        className="ck-input"
                        type="time"
                        value={toTime(t.thanksgivingOpensMin ?? t.opensAtMin)}
                        onChange={(e) =>
                          up((d) => {
                            const o = fromTime(e.target.value)
                            d.thanksgivingOpensMin = o
                            d.thanksgivingDueMin = afterOpen((d.thanksgivingDueMin ?? 0) % 1440, o)
                          })
                        }
                      />
                    </label>
                    <label className="ck-field">
                      <span className="ck-mono">Closes itself at</span>
                      <input
                        className="ck-input"
                        type="time"
                        value={toTime(t.thanksgivingDueMin)}
                        onChange={(e) =>
                          up((d) => void (d.thanksgivingDueMin = afterOpen(fromTime(e.target.value), d.thanksgivingOpensMin ?? d.opensAtMin)))
                        }
                      />
                    </label>
                  </>
                )}
              </div>
              <p className="ckl-say">
                {t.thanksgivingOff
                  ? `The ${t.label} check doesn't run on Thanksgiving. Crew don't see it and it never counts as missed.`
                  : t.thanksgivingDueMin != null
                    ? `On Thanksgiving crew can see and submit ${t.label} from ${label12(t.thanksgivingOpensMin ?? t.opensAtMin)}, and it closes itself at ${label12(t.thanksgivingDueMin)}.`
                    : `On Thanksgiving ${t.label} keeps its usual hours.`}
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
