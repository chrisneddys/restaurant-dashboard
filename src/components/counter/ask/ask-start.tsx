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

/** Opening the bar twice in two minutes shows the same rows at once instead of asking again. */
const BRIEF_KEEP_MS = 2 * 60_000
let lastBrief: { url: string; items: BriefItem[]; at: number } | null = null
function recent(url: string): BriefLoad | null {
  return lastBrief && lastBrief.url === url && Date.now() - lastBrief.at < BRIEF_KEEP_MS ? { items: lastBrief.items, done: true } : null
}
/** Test hook. */
export function forgetBrief(): void {
  lastBrief = null
}

/** Fetches the brief once per mount. Exported for the tests. */
export function useBrief(url = "/api/chat/brief"): BriefLoad {
  const [load, setLoad] = useState<BriefLoad>(() => recent(url) ?? { items: null, done: false })
  useEffect(() => {
    if (recent(url)) return
    const ac = new AbortController()
    fetch(url, { signal: ac.signal, headers: { accept: "application/json" } })
      .then(async (res) => {
        if (!res.ok) throw new Error(String(res.status))
        const body = (await res.json()) as Partial<Brief>
        const items = Array.isArray(body.items) ? body.items.filter(isItem) : []
        lastBrief = { url, items, at: Date.now() }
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
  rightNow,
  children,
}: {
  /** "Good evening, Chris." — decided on the server. */
  greeting: string
  onAsk: (question: string) => void
  /**
   * The "Right now" block, when the page sent the rows with itself (a
   * `Section` around `RightNowRows`, placeholder `RightNowHold`). Left out,
   * the rows are fetched from `GET /api/chat/brief` after mount, as before.
   */
  rightNow?: ReactNode
  /** "Pick up where you left off" — the page streams it in (see `PickUp`). */
  children?: ReactNode
}) {
  return (
    <div className="ath-start">
      <h1 className="ath-hello">
        {greeting ? `${greeting} ` : ""}What do you need to know?
      </h1>

      {rightNow === undefined ? <RightNowFetched onAsk={onAsk} /> : rightNow}

      {children}
    </div>
  )
}

/** The rows, fetched by the browser: the fallback when the page did not send them. */
function RightNowFetched({ onAsk }: { onAsk: (question: string) => void }) {
  const brief = useBrief()
  return <RightNow items={brief.done ? (brief.items ?? []) : null} onAsk={onAsk} />
}

/** The same rows under their own heading, for the bottom bar. */
export const AskStartRows = RightNowFetched

/** Three placeholder rows of the rows' own height, so nothing moves when they land. */
export function RightNowHold() {
  return <RightNow items={null} />
}

/** One row per item; tapping a row asks its own question. Nothing at all when there are none. */
export function RightNowRows({
  items,
  onAsk,
}: {
  items: readonly BriefItem[]
  onAsk: (question: string) => void
}) {
  return <RightNow items={items} onAsk={onAsk} />
}

/**
 * The block itself: `items` null while loading (three placeholder rows), the
 * rows once known, nothing when there are none. One component for both
 * states, so a block that loads in place keeps its own box.
 */
function RightNow({
  items,
  onAsk,
}: {
  items: readonly BriefItem[] | null
  onAsk?: (question: string) => void
}) {
  const rows = items?.filter(isItem) ?? null
  if (rows !== null && rows.length === 0) return null
  return (
    <section className="ath-block" aria-label="Right now" aria-busy={rows === null ? true : undefined}>
      <p className="ath-k">Right now, all stores · tap to ask about it</p>
      <div className="ath-now">
        {rows === null
          ? [0, 1, 2].map((i) => (
              <div className="ath-nowrow is-ph" key={i} aria-hidden="true">
                <i />
                <span>
                  <i />
                  <i />
                </span>
              </div>
            ))
          : rows.map((it) => (
              <button type="button" className="ath-nowrow" key={it.id} onClick={() => onAsk?.(it.question)}>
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
