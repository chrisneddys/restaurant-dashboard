"use client"

import { useState, type CSSProperties, type ReactNode } from "react"
import { IntentLink as Link } from "@/components/counter/shell/intent-link"
import { useSurfaceHref, type CellObject, type QueueItem, type Row } from "@/components/counter"
import { Button, MoreText } from "@/components/counter/ui"

/**
 * The open rows the stock pages share (Invoices, Vendors, Packaging,
 * Operations, Past inventories), desk and phone: a picture or figure at the
 * left, a bold name over a grey line, the amount at the right, the whole row
 * pressable. The look is in `counter-open-stock.css`; each list lays itself
 * out from its own width.
 */

/** What an adapter's table cell says, as plain text. */
export function cellText(cell: Row["cells"][string]): string {
  const v = isCell(cell) ? cell.v : cell
  return typeof v === "string" || typeof v === "number" ? String(v) : ""
}

/** The adapter marked this cell as the one to look at. */
export function cellHot(cell: Row["cells"][string]): boolean {
  return isCell(cell) && (cell.cls ?? "").includes("hot")
}

function isCell(cell: unknown): cell is CellObject {
  return typeof cell === "object" && cell !== null && "v" in cell
}

/** "137.8%", "4,823", "$1,747" as a number; null when the text holds none. */
export function cellNumber(text: string): number | null {
  const m = /-?\d[\d,]*(\.\d+)?/.exec(text)
  return m ? Number(m[0].replace(/,/g, "")) : null
}

/** Invoice unit codes as words: one, several, and "a case" after a price. */
const UNIT_WORDS: Record<string, [one: string, many: string]> = {
  cs: ["case", "cases"],
  case: ["case", "cases"],
  bx: ["box", "boxes"],
  bg: ["bag", "bags"],
  pk: ["pack", "packs"],
  ct: ["count", "count"],
  lb: ["pound", "pounds"],
  oz: ["ounce", "ounces"],
  gal: ["gallon", "gallons"],
}

/** "144 cs" as "144 cases", "$3.10 / lb" as "$3.10 a pound", "6 ea" as "6". A unit not listed stays as printed. */
export function plainUnits(text: string): string {
  const m = /^(.*\d)\s*(\/)?\s*([a-z]+)$/i.exec(text)
  if (!m) return text
  const [, figure, per, code] = m
  const unit = code.toLowerCase()
  if (unit === "ea" || unit === "each") return per ? `${figure} each` : figure
  const words = UNIT_WORDS[unit]
  if (!words) return text
  return per ? `${figure} a ${words[0]}` : `${figure} ${figure.trim() === "1" ? words[0] : words[1]}`
}

export type OpenRow = {
  key: string
  href?: string
  /** A photo, a date or an icon. Left out, the row starts at its name. */
  lead?: ReactNode
  title: string
  sub?: ReactNode
  /** A bar, between the name and the amount on the desk, under them on a phone. */
  mid?: ReactNode
  status?: ReactNode
  amount?: ReactNode
  amountSub?: ReactNode
  /** A heading drawn over the first row of each run that shares it: the day. */
  group?: string
}

/** How many rows a list opens with (DESIGN.md "Page layout": 5 to 8). */
const CAP = 8

export function OpenRows({ rows, label, cap = CAP, scope = "" }: { rows: OpenRow[]; label: string; cap?: number; scope?: string }) {
  // Which filter was showing when "Show all" was pressed: a new one starts short again.
  const [openFor, setOpenFor] = useState<string | null>(null)
  const all = openFor === scope
  const shown = all ? rows : rows.slice(0, cap)
  return (
    <div className="stk-list">
      <ul className="stk-rows" aria-label={label} data-lead={rows.some((r) => r.lead !== undefined)} data-mid={rows.some((r) => r.mid !== undefined)}>
        {shown.map((r, i) => (
          <OpenRowItem
            key={r.key}
            row={r}
            index={all && i >= cap ? i - cap : i}
            heading={r.group !== undefined && r.group !== shown[i - 1]?.group ? r.group : null}
          />
        ))}
      </ul>
      {rows.length > cap ? (
        <Button onClick={() => setOpenFor(all ? null : scope)} aria-expanded={all}>
          {all ? "Show fewer" : `Show all ${rows.length}`}
        </Button>
      ) : null}
    </div>
  )
}

function OpenRowItem({ row: r, index, heading }: { row: OpenRow; index: number; heading: string | null }) {
  const body = (
    <>
      {r.lead !== undefined ? <span className="stk-row__lead">{r.lead}</span> : null}
      <span className="stk-row__main">
        <b>{r.title}</b>
        {r.sub ? <span>{r.sub}</span> : null}
      </span>
      {r.mid ? <span className="stk-row__mid">{r.mid}</span> : null}
      {r.status ? <span className="stk-row__status">{r.status}</span> : null}
      {r.amount !== undefined ? (
        <span className="stk-row__amt">
          <b>{r.amount}</b>
          {r.amountSub ? <span>{r.amountSub}</span> : null}
        </span>
      ) : null}
    </>
  )
  return (
    <li style={{ "--i": Math.min(index, 8) } as CSSProperties}>
      {heading ? <span className="stk-day">{heading}</span> : null}
      {r.href ? (
        <Link className="stk-row" href={r.href}>
          {body}
        </Link>
      ) : (
        <div className="stk-row">{body}</div>
      )}
    </li>
  )
}

/** A name's first letter on a round tile, where there is no picture of it. */
export function Letter({ name }: { name: string }) {
  return (
    <span className="stk-letter" aria-hidden="true">
      {name.charAt(0).toUpperCase()}
    </span>
  )
}

/** One bar, 0..100, that grows in from the left. */
export function ShareBar({ pct, tone }: { pct: number; tone?: "bad" | "soft" }) {
  return (
    <span className="stk-bar" data-tone={tone} aria-hidden="true">
      <i style={{ width: `${Math.max(1, Math.min(100, pct))}%` }} />
    </span>
  )
}

/** Weeks as columns, for reading only: nothing opens. */
export function WeekColumns({ title, bars, label }: { title: string; bars: Array<{ label: string; value: number; top: string }>; label: string }) {
  const max = Math.max(1, ...bars.map((b) => b.value))
  return (
    <figure className="stk-weeks" aria-label={label}>
      <figcaption className="cu-weeks__title">{title}</figcaption>
      <ol className="stk-weeks__in">
        {bars.map((b, i) => (
          // `--h`: the bar's share of the room its two labels leave, as in `WeekBars`.
          <li key={b.label} style={{ "--h": Math.max(2, (b.value / max) * 100) } as CSSProperties}>
            <b>{b.top}</b>
            <i style={{ "--i": i } as CSSProperties} />
            <span>{b.label}</span>
          </li>
        ))}
      </ol>
    </figure>
  )
}

/** What to do, from an adapter's worklist: the figure, what it is, and one way to act on it. */
export function ToDoRows({ items, none }: { items: QueueItem[]; none: string }) {
  const surface = useSurfaceHref()
  if (items.length === 0) return <p className="stk-quiet">{none}</p>
  return (
    <ul className="stk-todo">
      {items.map((i) => (
        <li key={i.key} data-tone={i.tone}>
          <span className="stk-todo__n">
            {i.lead}
            {i.unit ? <small>{i.unit}</small> : null}
          </span>
          <span className="stk-todo__say">
            <b>{i.title}</b>
            <span>
              <MoreText>{i.body}</MoreText>
            </span>
          </span>
          {i.act && i.href ? (
            <Link className="cu-btn" href={surface(i.href)}>
              {i.act}
            </Link>
          ) : null}
        </li>
      ))}
    </ul>
  )
}
