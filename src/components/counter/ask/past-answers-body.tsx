"use client"

import { BUSINESS_TIME_ZONE, businessCalendarDate } from "@/lib/counter/business-date"
import { shortDay } from "@/lib/counter/when"
import { useEffect, useRef, useState } from "react"
import { Section } from "@/components/counter/surface/section"
import { SearchGlyph } from "@/components/counter/surface/search-glyph"
import { PAST_SHOWN } from "@/lib/counter/ask-past"
import type { AskConversation } from "@/lib/counter/adapters/ask"
import type { SectionSource } from "@/lib/counter/section-data"
import { threadClock } from "@/lib/counter/thread-groups"
import type { PastAnswersProps } from "./past-answers"

/**
 * PAST ANSWERS — mock-up C4A5. Loaded on demand by `past-answers.tsx`.
 *
 * ```
 * .ath-past
 *   label.ath-search   search what you asked (writes ?cq=, debounced by the page)
 *   .ath-k             TODAY / THIS WEEK / EARLIER
 *   button.ath-prow    title · "2 questions · 5:02 pm" · the last answer's figure
 *   .ath-pfoot         "14 answers" · Delete all (asks twice)
 * ```
 *
 * The figure on the right is the thread's last answer's first filed figure
 * (`AskConversation.lastFigure`), so it is a number the reader was actually
 * given. The mock's pin glyph is left out: threads have no pinned state in
 * the data model. Rename and delete for ONE thread live on the thread itself
 * (`ThreadActions`), so a row is one tap target with nothing hidden behind it.
 */
export function PastAnswersBody({
  data,
  query,
  onQuery,
  today,
  currentId,
  onOpen,
  onDeleteAll,
}: PastAnswersProps) {
  const search = useRef<HTMLInputElement>(null)
  // "/" focuses search on the desk, as the old rail did.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return
      e.preventDefault()
      search.current?.focus()
    }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [])

  return (
    <div className="ath-past">
      <label className="ath-search">
        <SearchGlyph />
        <input
          ref={search}
          type="search"
          value={query}
          placeholder="Search what you asked"
          aria-label="Search past answers"
          onChange={(e) => onQuery(e.target.value)}
        />
      </label>
      <Section bare title="Past answers" data={data as SectionSource<AskConversation[]>} placeholder={<PastHold />}>
        {(items) =>
          items.length === 0 ? (
            <p className="ath-empty">{query.trim() ? "Nothing you asked matches that." : "Nothing asked yet."}</p>
          ) : (
            <>
              {groupPast(items, today).map((g) => (
                <section key={g.label} className="ath-pgroup" aria-label={g.label}>
                  <p className="ath-k">{g.label}</p>
                  {g.items.map((c) => (
                    <PastRow key={c.id} c={c} today={today} current={c.id === currentId} onOpen={onOpen} />
                  ))}
                </section>
              ))}
              {items.length >= PAST_SHOWN && !query.trim() ? <p className="ath-pnote">Showing the newest {PAST_SHOWN}. Search to find older ones.</p> : null}
              {/* Deletes every answer, not the ones found, so not beside a search. */}
              {onDeleteAll && !query.trim() ? <DeleteAll count={items.length} more={items.length >= PAST_SHOWN} onDeleteAll={onDeleteAll} /> : null}
            </>
          )
        }
      </Section>
    </div>
  )
}

function PastRow({
  c,
  today,
  current,
  onOpen,
}: {
  c: AskConversation
  today: Date
  current: boolean
  onOpen: (id: string) => void
}) {
  const fig = c.lastFigure
  const tone = fig?.direction === "down" ? "is-bad" : fig?.direction === "up" ? "is-good" : ""
  return (
    <button
      type="button"
      className="ath-prow"
      onClick={() => onOpen(c.id)}
      {...(current ? { "aria-current": true as const } : {})}
    >
      <span className="ath-prow__t">
        <b>{c.title ?? "Untitled"}</b>
        <span>
          {c.turns} question{c.turns === 1 ? "" : "s"} · {whenLabel(new Date(c.updatedAt), today)}
        </span>
      </span>
      {fig ? <span className={`ath-prow__v ${tone}`}>{fig.value}</span> : null}
    </button>
  )
}

function DeleteAll({ count, more, onDeleteAll }: { count: number; more: boolean; onDeleteAll: () => Promise<string | null> }) {
  const [arming, setArming] = useState(false)
  const [said, setSaid] = useState<string | null>(null)
  return (
    <div className="ath-pfoot">
      <span>{said ?? (more ? "" : `${count} answer${count === 1 ? "" : "s"}`)}</span>
      <button
        type="button"
        className={arming ? "is-arming" : undefined}
        onClick={() => {
          if (!arming) {
            setSaid(null)
            setArming(true)
            return
          }
          setArming(false)
          void onDeleteAll().then((err) => setSaid(err))
        }}
        onBlur={() => setArming(false)}
      >
        {arming ? more ? "Delete every answer for good?" : `Delete all ${count} for good?` : "Delete all"}
      </button>
    </div>
  )
}

function PastHold() {
  return (
    <div className="ath-pgroup" aria-hidden="true">
      {[0, 1, 2, 3].map((i) => (
        <div className="ath-prow is-ph" key={i}>
          <span className="ath-prow__t">
            <i />
            <i />
          </span>
        </div>
      ))}
    </div>
  )
}

const DAY = 86_400_000
function dayStart(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
}

/** Today / This week / Earlier — the mock's three groups, newest first. */
export function groupPast<T extends { updatedAt: Date | string }>(
  items: readonly T[],
  today: Date,
): { label: string; items: T[] }[] {
  const groups: { label: string; items: T[] }[] = []
  for (const it of items) {
    const days = Math.round((dayStart(today) - dayStart(businessCalendarDate(new Date(it.updatedAt)))) / DAY)
    const label = days <= 0 ? "Today" : days < 7 ? "This week" : "Earlier"
    const last = groups.at(-1)
    if (last?.label === label) last.items.push(it)
    else groups.push({ label, items: [it] })
  }
  return groups
}

function whenLabel(d: Date, today: Date): string {
  const days = Math.round((dayStart(today) - dayStart(businessCalendarDate(d))) / DAY)
  if (days <= 0) return threadClock(d)
  if (days < 7) return d.toLocaleDateString("en-US", { weekday: "long", timeZone: BUSINESS_TIME_ZONE })
  return shortDay(d)
}
