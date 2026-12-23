"use client"

import type { ReactNode } from "react"
import { CneMark } from "@/components/counter/brand/cne-mark"

/**
 * The Ask screen's own head (mock-ups C4A1–A4): the CNE AI mark on the left,
 * "search past answers" and "new question" on the right. In the history view
 * it carries the title "Past answers" instead of the mark, and the search
 * glyph becomes "back to the answer".
 *
 * The mark talks while an answer is being read aloud.
 */
export function AskHead({
  title,
  scope,
  talking = false,
  onSearch,
  onBack,
  onNew,
  children,
}: {
  /** A text title in place of the mark — "Past answers". */
  title?: string
  /** What a question will be asked about: "Glendale · Yesterday". */
  scope?: string
  talking?: boolean
  /** Opens Past answers. Absent on the desk, where they are always shown. */
  onSearch?: () => void
  /** Leaves Past answers for the thread. */
  onBack?: () => void
  /** "New question". Absent on the desk's Past answers rail — the column has it. */
  onNew?: () => void
  /** Anything else for the head — the thread's rename/delete on the desk. */
  children?: ReactNode
}) {
  return (
    <header className="ath-head">
      {title ? (
        <h1 className="ath-head__t">{title}</h1>
      ) : (
        <span className="ath-head__mark">
          <CneMark height={28} ai motion={talking ? "talk" : "none"} />
        </span>
      )}
      {scope ? <span className="ath-head__s">{scope}</span> : null}
      <span className="ath-head__x">
        {children}
        {onBack ? (
          <button type="button" className="ath-ib" aria-label="Back to the answer" onClick={onBack}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M15 5l-7 7 7 7" />
            </svg>
          </button>
        ) : null}
        {onSearch ? (
          <button type="button" className="ath-ib" aria-label="Search past answers" onClick={onSearch}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="11" cy="11" r="6" />
              <path d="M20 20l-4.5-4.5" />
            </svg>
          </button>
        ) : null}
        {onNew ? (
          <button type="button" className="ath-ib" aria-label="New question" onClick={onNew}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 5v14M5 12h14" />
            </svg>
          </button>
        ) : null}
      </span>
    </header>
  )
}
