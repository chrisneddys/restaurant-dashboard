"use client"

import { useEffect, useState, type ReactNode } from "react"
import { ThreadChevron } from "@/components/counter/ask/thread-answer"

/**
 * THE START SCREEN — mock-up C4A1.
 *
 * ```
 * .ath-start
 *   h1.ath-hello         "Good evening, Chris. What do you need to know?"
 *   .ath-k               RIGHT NOW · TAP TO ASK ABOUT IT
 *   .ath-now             one row per brief item: value · label · sub · ›
 *   .ath-k               PICK UP WHERE YOU LEFT OFF
 *   .ath-chips           the last few threads, by title (`PickUp`)
 * ```
 *
 * "Right now" is `GET /api/chat/brief` — real figures, worked out on the
 * server; tapping a row asks that row's own `question`. While it loads, three
 * placeholder rows of the same height hold the space so nothing moves when it
 * lands. If it fails or comes back empty the block is simply absent: no
 * example rows, ever.
 */

export interface BriefItem {
  id: string
  value: string
  label: string
  sub: string
  tone: "good" | "bad" | "neutral"
  question: string
}

export interface Brief {
  asOf: string
  items: BriefItem[]
}

type BriefLoad = { items: BriefItem[] | null; done: boolean }

/** Fetches the brief once per mount. Exported for the tests. */
export function useBrief(url = "/api/chat/brief"): BriefLoad {
  const [load, setLoad] = useState<BriefLoad>({ items: null, done: false })
  useEffect(() => {
    const ac = new AbortController()
    fetch(url, { signal: ac.signal, headers: { accept: "application/json" } })
      .then(async (res) => {
        if (!res.ok) throw new Error(String(res.status))
        const body = (await res.json()) as Partial<Brief>
        const items = Array.isArray(body.items) ? body.items.filter(isItem) : []
        setLoad({ items, done: true })
      })
      .catch(() => {
        if (!ac.signal.aborted) setLoad({ items: [], done: true })
      })
    return () => ac.abort()
  }, [url])
  return load
}

function isItem(v: unknown): v is BriefItem {
  if (typeof v !== "object" || v === null) return false
  const o = v as Record<string, unknown>
  return (
    typeof o.id === "string" &&
    typeof o.value === "string" &&
    typeof o.label === "string" &&
    typeof o.question === "string" &&
    o.question.trim().length > 0
  )
}

export function AskStart({
  greeting,
  onAsk,
  children,
}: {
  /** "Good evening, Chris." — decided on the server. */
  greeting: string
  onAsk: (question: string) => void
  /** "Pick up where you left off" — the page streams it in (see `PickUp`). */
  children?: ReactNode
}) {
  const brief = useBrief()

  return (
    <div className="ath-start">
      <h1 className="ath-hello">
        {greeting ? `${greeting} ` : ""}What do you need to know?
      </h1>

      {!brief.done ? (
        <section className="ath-block" aria-label="Right now" aria-busy="true">
          <p className="ath-k">Right now · tap to ask about it</p>
          <div className="ath-now">
            {[0, 1, 2].map((i) => (
              <div className="ath-nowrow is-ph" key={i} aria-hidden="true">
                <i />
                <span>
                  <i />
                  <i />
                </span>
              </div>
            ))}
          </div>
        </section>
      ) : brief.items && brief.items.length > 0 ? (
        <section className="ath-block" aria-label="Right now">
          <p className="ath-k">Right now · tap to ask about it</p>
          <div className="ath-now">
            {brief.items.map((it) => (
              <button type="button" className="ath-nowrow" key={it.id} onClick={() => onAsk(it.question)}>
                <span className={`ath-nowrow__v is-${it.tone === "good" || it.tone === "bad" ? it.tone : "neutral"}`}>
                  {it.value}
                </span>
                <span className="ath-nowrow__t">
                  <b>{it.label}</b>
                  {it.sub ? <span>{it.sub}</span> : null}
                </span>
                <ThreadChevron />
              </button>
            ))}
          </div>
        </section>
      ) : null}

      {children}
    </div>
  )
}

/** The last few threads, by title — tap one to reopen it. */
export function PickUp({
  items,
  onOpen,
}: {
  items: readonly { id: string; title: string | null }[]
  onOpen: (id: string) => void
}) {
  const picks = items.filter((r) => r.title).slice(0, 3)
  if (picks.length === 0) return null
  return (
    <section className="ath-block" aria-label="Pick up where you left off">
      <p className="ath-k">Pick up where you left off</p>
      <div className="ath-chips">
        {picks.map((r) => (
          <button type="button" className="ath-chip" key={r.id} onClick={() => onOpen(r.id)}>
            {r.title}
          </button>
        ))}
      </div>
    </section>
  )
}
