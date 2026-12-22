"use client"

import type { ReactNode } from "react"
import { PageHead, useOnPhone, usePageChrome } from "@/components/counter"
import { IntentLink } from "@/components/counter/shell/intent-link"

/**
 * What the joined-up pages share (write-ups, one person, one check task, a
 * store's day, reviews, add-ons): the head that is right on either surface, a
 * titled block, and pressed filters. Styles: `counter-linked.css`, prefix `lk`.
 */

/** The page's title: the desk's page head, or the phone's big title over a line. */
export function RecordHead({ title, sub, leaf, children }: { title: string; sub: string; leaf?: string; children?: ReactNode }) {
  usePageChrome({ leaf: leaf ?? title })
  const phone = useOnPhone()
  if (!phone) {
    return (
      <PageHead title={title} sub={sub}>
        {children}
      </PageHead>
    )
  }
  return (
    <div>
      <h2 className="mtitle">{title}</h2>
      <p className="msub">{sub}</p>
    </div>
  )
}

export function Block({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="lk-block">
      <div className="sec__head">
        <h3>{title}</h3>
        {note ? <span className="k">{note}</span> : null}
      </div>
      {children}
    </section>
  )
}

/** A line that is only read. A line that opens something is `OpenRow`. */
export function ReadRow({ title, sub, end }: { title: ReactNode; sub?: ReactNode; end?: ReactNode }) {
  return (
    <li className="lk-row">
      <div>
        <b>{title}</b>
        {sub ? <span>{sub}</span> : null}
      </div>
      {end ? <span>{end}</span> : null}
    </li>
  )
}

/** A filter that is on or off. With `href` it changes the address, so the narrowed page can be shared. */
export function Chip({ on, onClick, href, children }: { on: boolean; children: ReactNode } & ({ onClick: () => void; href?: never } | { href: string; onClick?: never })) {
  if (href !== undefined) {
    return (
      <IntentLink className="tog" aria-pressed={on} role="button" href={href} scroll={false}>
        {children}
      </IntentLink>
    )
  }
  return (
    <button type="button" className="tog" aria-pressed={on} onClick={onClick}>
      {children}
    </button>
  )
}
