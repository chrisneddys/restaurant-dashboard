"use client"

import { useState, type ReactNode } from "react"
import { IntentLink as Link } from "@/components/counter/shell/intent-link"
import { Button, ButtonRow } from "@/components/counter/ui"

/**
 * The money pages' three open shapes (Overview, Needs you, The week ahead,
 * Orders, Sales, P&L, Food cost, Labor), shared by the desk and the phone.
 * Styles: `counter-open-money.css`, prefix `mny`.
 */

/** Scopes the money pages' open look. It draws no box of its own. */
export function MoneyPage({ children }: { children: ReactNode }) {
  return <div className="mny">{children}</div>
}

/** The chat's "right now" list: a figure, a bold line over a grey one, and where a press goes. */
export function OpenRows({ children, label }: { children: ReactNode; label?: string }) {
  return (
    <ul className="mny-rows" aria-label={label}>
      {children}
    </ul>
  )
}

type OpenRowProps = {
  /** The figure on the left. */
  lead?: ReactNode
  title: ReactNode
  sub?: ReactNode
  /** Quiet words or an amount on the right. */
  end?: ReactNode
  bad?: boolean
} & ({ href: string; onClick?: never } | { href?: never; onClick: () => void })

export function OpenRow({ lead, title, sub, end, bad, href, onClick }: OpenRowProps) {
  const body = (
    <>
      {lead !== undefined ? <span className="mny-row__v">{lead}</span> : null}
      <span className="mny-row__t">
        <b>{title}</b>
        {sub ? <span>{sub}</span> : null}
      </span>
      {end ? <span className="mny-row__end">{end}</span> : null}
      <span className="mny-row__go" aria-hidden="true">
        ›
      </span>
    </>
  )
  const cls = bad ? "mny-row mny-row--bad" : "mny-row"
  return (
    <li>
      {href !== undefined ? (
        <Link className={cls} href={href}>
          {body}
        </Link>
      ) : (
        <button type="button" className={cls} onClick={onClick}>
          {body}
        </button>
      )}
    </li>
  )
}

export type Fact = { key: string; label: string; note?: string; value: string; bad?: boolean }

/** Label and amount, one line each: what a strip of small figure boxes becomes. */
export function Facts({ rows }: { rows: Fact[] }) {
  if (rows.length === 0) return null
  return (
    <dl className="mny-facts">
      {rows.map((r) => (
        <div key={r.key}>
          <dt>
            {r.label}
            {r.note ? <small>{r.note}</small> : null}
          </dt>
          <dd className={r.bad ? "is-bad" : undefined}>{r.value}</dd>
        </div>
      ))}
    </dl>
  )
}

/** A list stops at eight rows (DESIGN.md "Page layout" rule 5); the button opens the rest in place. */
export function Capped<T>({
  rows,
  cap = 8,
  noun,
  children,
}: {
  rows: T[]
  cap?: number
  /** What the rows are, for "Show all 30 days". */
  noun: string
  children: (shown: T[]) => ReactNode
}) {
  const [all, setAll] = useState(false)
  // One hidden row is not worth a button.
  const capped = rows.length > cap + 1
  return (
    <>
      {children(capped && !all ? rows.slice(0, cap) : rows)}
      {capped ? (
        <div className="mny-more">
          <ButtonRow>
            <Button onClick={() => setAll((v) => !v)}>{all ? "Show fewer" : `Show all ${rows.length} ${noun}`}</Button>
          </ButtonRow>
        </div>
      ) : null}
    </>
  )
}
