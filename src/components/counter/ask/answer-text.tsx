"use client"

import { Fragment, type ReactNode } from "react"
import { IntentLink } from "@/components/counter/shell/intent-link"
import { useSurfaceHref } from "@/components/counter/shell/use-surface"
import type { AnswerLink } from "@/lib/chat/links-for"
import type { LinkedText } from "@/lib/chat/link-words"

/**
 * An answer's words, with each record it names pressable. The addresses come
 * from the look-ups (`links-for.ts`), never from the model. Bold is drawn as
 * bold and list marks as bullets: the model writes both now and then, and the
 * asterisks used to reach the page.
 */
export function AnswerText({ text, link }: { text: string; link: (text: string) => LinkedText }) {
  const parts = tidy(text).split(/\*\*(.+?)\*\*/g)
  return (
    <>
      {parts.map((p, i) => {
        const inside = <Linked parts={link(p)} />
        return i % 2 === 1 ? <b key={i}>{inside}</b> : <Fragment key={i}>{inside}</Fragment>
      })}
    </>
  )
}

function tidy(text: string): string {
  return text
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*[-*]\s+/gm, "• ")
    // A table the model typed: its rule line says nothing, its cells still do.
    .replace(/^\s*\|?[\s:|-]*-{3,}[\s:|-]*\|?\s*$\n?/gm, "")
    .replace(/^\s*\|(.+)\|\s*$/gm, (_, row: string) => row.split("|").map((c) => c.trim()).filter(Boolean).join(" · "))
}

function Linked({ parts }: { parts: LinkedText }): ReactNode {
  const href = useSurfaceHref()
  return parts.map((p, i) =>
    typeof p === "string" ? (
      p
    ) : (
      <IntentLink key={i} className="ath-link" href={href(p.link.href)} title={`Open ${p.link.label}`}>
        {p.text}
      </IntentLink>
    ),
  )
}

/** One row per record the answer is about, each opening its own page. */
export function OpenRecords({ records }: { records: readonly AnswerLink[] }) {
  const href = useSurfaceHref()
  if (records.length === 0) return null
  return (
    <div className="ath-rows">
      {records.map((r) => (
        <IntentLink key={r.href} className="ath-row is-open" href={href(r.href)}>
          <span className="ath-row__t">Open {r.label}</span>
          <svg className="ath-chev" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M6 3l5 5-5 5" />
          </svg>
        </IntentLink>
      ))}
    </div>
  )
}

/** What the answer read, each opening the page with the same figures at the same dates. */
export function SourceChips({ sources }: { sources: ReadonlyArray<{ label: string; href: string | null }> }) {
  const href = useSurfaceHref()
  return (
    <span className="ath-srcs" role="list" aria-label="Sources this answer read">
      {sources.map((s) => (
        <span role="listitem" key={s.label}>
          {s.href ? (
            <IntentLink className="ath-src is-link" href={href(s.href)}>
              {s.label}
            </IntentLink>
          ) : (
            <span className="ath-src">{s.label}</span>
          )}
        </span>
      ))}
    </span>
  )
}
