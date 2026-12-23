"use client"

import { useEffect, useState } from "react"
import { format } from "date-fns/format"
import { IntentLink } from "@/components/counter/shell/intent-link"
import { AskStartRows } from "./ask-start"
import { ThreadChevron } from "./thread-answer"

interface Past {
  id: string
  title: string
  updatedAt: string
}

/** The last two conversations, once per open. A failed read leaves the block out. */
function useLastAsked(): Past[] {
  const [rows, setRows] = useState<Past[]>([])
  useEffect(() => {
    const ac = new AbortController()
    fetch("/api/chat/conversations?limit=4", { signal: ac.signal })
      .then(async (res) => {
        if (!res.ok) return
        const body = (await res.json()) as { conversations?: Array<{ id: string; title: string | null; updatedAt: string }> }
        setRows((body.conversations ?? []).flatMap((c) => (c.title ? [{ id: c.id, title: c.title, updatedAt: c.updatedAt }] : [])).slice(0, 2))
      })
      .catch(() => undefined)
    return () => ac.abort()
  }, [])
  return rows
}

/** "Today", "Yesterday", "Dec 18". */
export function askedWhen(at: Date, today: Date): string {
  const days = Math.round((new Date(today).setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / 86_400_000)
  return days <= 0 ? "Today" : days === 1 ? "Yesterday" : format(at, "MMM d")
}

/** What the open bar shows before anything is asked: what is worth asking now, this page's questions, the last two asked. */
export function AskOpening({
  suggestions,
  today,
  onAsk,
}: {
  suggestions: readonly string[]
  today: Date
  onAsk: (question: string) => void
}) {
  const past = useLastAsked()
  return (
    <div className="askp__open">
      <AskStartRows onAsk={onAsk} />
      {suggestions.length > 0 ? (
        <section className="ath-block" aria-label="About this page">
          <p className="ath-k">About this page</p>
          <div className="ath-chips">
            {suggestions.slice(0, 3).map((q) => (
              <button type="button" className="ath-chip" key={q} onClick={() => onAsk(q)}>
                {q}
              </button>
            ))}
          </div>
        </section>
      ) : null}
      {past.length > 0 ? (
        <section className="ath-block" aria-label="You asked before">
          <p className="ath-k">You asked before</p>
          <div>
            {past.map((p) => (
              <IntentLink className="ath-row is-open" key={p.id} href={`/dashboard/ask?c=${encodeURIComponent(p.id)}`}>
                <span className="ath-row__t">{p.title}</span>
                <span className="ath-row__s">{askedWhen(new Date(p.updatedAt), today)}</span>
                <ThreadChevron />
              </IntentLink>
            ))}
          </div>
        </section>
      ) : null}
    </div>
  )
}
