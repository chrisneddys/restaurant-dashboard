"use client"

import { useEffect, useRef, useState, type CSSProperties } from "react"
import { Button, type ActState } from "@/components/counter/ui"
import { saveCheckPhotoKeepDays } from "@/lib/counter/actions/checks"
import { MAX_PHOTO_KEEP_DAYS, MIN_PHOTO_KEEP_DAYS } from "@/lib/checks/photo-keep"
import { Icon } from "../kit"
import { PaneHead, type LinksSave } from "./links-bits"

const AGES: Array<[days: number, label: string]> = [
  [0, "Today"], [14, "2 weeks"], [28, "4 weeks"], [60, "2 months"], [88, "3 months"], [120, "4 months"], [170, "6 months"], [300, "10 months"],
]
const CHOICES: Array<[days: number | null, title: string, hint: string]> = [
  [30, "30 days", "Uses the least space"],
  [90, "90 days", "About three months"],
  [180, "180 days", "About six months"],
  [null, "Forever", "Never deleted"],
]

export const keptWords = (days: number | null) => (days === null ? "Kept forever" : `Kept for ${days} days`)

/** "November 24", with the year when it is not this one. */
function dayBefore(today: string, days: number): string {
  const d = new Date(`${today}T12:00:00.000Z`)
  d.setUTCDate(d.getUTCDate() - days)
  const sameYear = d.getUTCFullYear() === Number(today.slice(0, 4))
  return d.toLocaleDateString("en-US", { timeZone: "UTC", month: "long", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) })
}

/** How long crew photos stay, drawn as what stays and what goes, with a warning before a shorter time is saved. */
export function PhotoPane({ days, today, save, saving, show }: { days: number | null; today: string; save: LinksSave; saving: ActState; show: (days: number | null) => void }) {
  const listed = CHOICES.some(([d]) => d === days)
  /** The choice tapped but not saved, or null while nothing is changed. */
  const [pick, setPick] = useState<{ days: number | null } | "other" | null>(null)
  const [typed, setTyped] = useState("")
  const foot = useRef<HTMLDivElement>(null)
  const other = pick === "other" || (pick === null && !listed)
  const text = pick === "other" ? typed : String(days ?? "")
  const wanted = pick === null ? days : pick === "other" ? (/^\d+$/.test(typed) ? Number(typed) : undefined) : pick.days
  const good = wanted === null || (wanted !== undefined && wanted >= MIN_PHOTO_KEEP_DAYS && wanted <= MAX_PHOTO_KEEP_DAYS)
  const changed = pick !== null && good && wanted !== days
  const shorter = changed && wanted != null && (days === null || wanted < days)
  useEffect(() => {
    // On a phone the warning sits under the choices: bring it into view.
    if (changed) foot.current?.scrollIntoView?.({ block: "nearest" })
  }, [changed])

  const put = (next: number | null, said: string, undo?: () => void) =>
    save("photos", () => saveCheckPhotoKeepDays({ days: next }), { optimistic: () => show(next), said, undo })
  const words = (d: number | null) => (d === null ? "Photos now stay forever" : `Photos now stay ${d} days`)
  const keep = () => {
    if (!changed || wanted === undefined) return
    setPick(null)
    put(wanted, words(wanted), () => put(days, words(days)))
  }

  const option = (key: string, on: boolean, title: string, hint: string, onPick: () => void) => (
    <button key={key} type="button" role="radio" aria-checked={on} onClick={onPick}>
      <i aria-hidden />
      <span>
        <b>{title}</b>
        <small>{hint}</small>
      </span>
    </button>
  )
  return (
    <>
      <PaneHead title="Photo storage" sub={`${keptWords(days)} now`} />
      <div className="ckk-scroll ckk-swap ckl-photos">
        <p>How long should crew photos stay? When time is up only the photo goes. The check, its ticks and its messages stay.</p>
        <div className="ckl-ages" aria-hidden>
          {AGES.map(([age, label], i) => (
            <figure key={age} className={good && wanted != null && age > wanted ? "is-gone" : undefined} style={{ "--i": i } as CSSProperties}>
              <div>
                <i>
                  <Icon name="ok" />
                </i>
                <Scene n={i} />
              </div>
              <figcaption>{label}</figcaption>
            </figure>
          ))}
        </div>
        <div className="ckl-choices" role="radiogroup" aria-label="Keep photos for">
          {CHOICES.map(([d, title, hint]) =>
            option(title, !other && wanted === d, title, hint, () => setPick(d === days ? null : { days: d })),
          )}
          {option("other", other, "Another number", `From ${MIN_PHOTO_KEEP_DAYS} to ${MAX_PHOTO_KEEP_DAYS} days`, () => {
            if (pick === "other") return
            setTyped(listed ? "" : String(days))
            setPick("other")
          })}
        </div>
        {other && (
          <label className="ckl-days ckk-in">
            <input
              inputMode="numeric"
              maxLength={3}
              autoComplete="off"
              aria-label="Days to keep photos"
              autoFocus={pick === "other"}
              value={text}
              onChange={(e) => {
                setPick("other")
                setTyped(e.target.value.replace(/\D/g, ""))
              }}
            />
            <span>days</span>
            {pick === "other" && typed !== "" && !good && (
              <small className="ckk-bad" role="alert">
                Pick from {MIN_PHOTO_KEEP_DAYS} to {MAX_PHOTO_KEEP_DAYS}.
              </small>
            )}
          </label>
        )}
        {changed && (
          <div className={`ckl-save ckk-in${shorter ? " is-bad" : ""}`} ref={foot}>
            <p role="status">
              {shorter ? (
                <>
                  <b>Photos from before {dayBefore(today, wanted!)} are deleted, starting tonight.</b> They can’t come back.
                </>
              ) : wanted === null ? (
                "Photos will never be deleted."
              ) : (
                `Photos will stay for ${wanted} days.`
              )}
            </p>
            <Button onClick={() => setPick(null)}>Cancel</Button>
            <Button variant="primary" disabled={saving === "busy"} onClick={keep}>
              Save
            </Button>
          </div>
        )}
      </div>
    </>
  )
}

/** A small drawn kitchen, standing in for a crew photo. */
function Scene({ n }: { n: number }) {
  return (
    <svg viewBox="0 0 60 60" className={`ckl-scene ckl-scene--${(n % 4) + 1}`}>
      <rect className="w" width="60" height="60" />
      <rect className="f" y="45" width="60" height="15" />
      {n % 2 === 0 ? (
        <>
          <rect className="a" x="6" y="22" width="48" height="23" rx="2" />
          <rect className="b" x="6" y="22" width="48" height="5" />
          <circle className="b" cx="16" cy="36" r="3" />
          <circle className="b" cx="27" cy="36" r="3" />
          <rect className="b" x="37" y="32" width="12" height="8" rx="1" />
        </>
      ) : (
        <>
          <rect className="a" x="8" y="17" width="44" height="2.5" />
          <rect className="a" x="8" y="34" width="44" height="2.5" />
          <rect className="b" x="12" y="9" width="12" height="8" rx="1" />
          <rect className="a" x="28" y="7" width="9" height="10" rx="1" />
          <rect className="b" x="26" y="25" width="18" height="9" rx="1" />
        </>
      )}
    </svg>
  )
}
