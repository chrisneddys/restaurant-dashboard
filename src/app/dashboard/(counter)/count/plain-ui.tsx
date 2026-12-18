"use client"

import type { CSSProperties, ReactNode } from "react"
import { Status, type StatusTone } from "@/components/counter/ui"
import { STATUS_WORDS, num, qtyWords, type DisplayUnit, type PlainFigures, type PlainStatus } from "@/lib/counter/inventory-plain"

/**
 * The pieces Inventory made plain draws on a store's screen and an item
 * opened in place: the status in words, the three-part bar and the little
 * "7 sold · 2 left · 3 missing" line. Colours are Counter tokens in
 * `counter-inventory-plain.css`; a status is always its words too, never
 * colour alone.
 */

/** The shared `Status` tone for each: missing is bad, over-ordered a warning, adds up good, can't tell waiting on data. */
export const STATUS_TONE: Record<PlainStatus, StatusTone> = { missing: "bad", over: "warn", ok: "good", cant: "wait" }

/** Missing a lot, Over-ordered, Adds up or Can't tell yet, as the shared status block. */
export function PlainPill({ status }: { status: PlainStatus }) {
  return <Status tone={STATUS_TONE[status]}>{STATUS_WORDS[status]}</Status>
}

type Shares = { sold: number; logged: number; moved: number; left: number; missing: number }

/**
 * One bar split in the order of the sum (DESIGN.md "Pictures and motion that
 * explain" 2): sold, then anything moved to another store, then left on the shelf, then missing. The parts grow in
 * one after another the first time a screen's figures arrive.
 */
export function StackBar({ shares, figs, unit, small = false }: { shares: Shares | null; figs: PlainFigures; unit: string; small?: boolean }) {
  if (!shares) return <span className={small ? "ip-bar ip-bar--sm ip-bar--none" : "ip-bar ip-bar--none"} aria-hidden="true" />
  const moved = figs.movedOut ? `, moved to another store ${num(figs.movedOut)}` : ""
  const said = `Sold ${num(figs.sold ?? 0)}${moved}, left ${num(figs.left ?? 0)}, missing ${num(figs.missing ?? 0)} ${unit}`
  const part = (k: keyof Shares, i: number) =>
    shares[k] > 0 ? <i key={k} data-part={k} style={{ width: `${(shares[k] * 100).toFixed(2)}%`, "--i": i } as CSSProperties} /> : null
  return (
    <span className={small ? "ip-bar ip-bar--sm" : "ip-bar"} role="img" aria-label={said}>
      {part("sold", 0)}
      {part("logged", 1)}
      {part("moved", 2)}
      {part("left", 3)}
      {part("missing", 4)}
    </span>
  )
}

/** The bar's key, once above a list. */
export function BarKey({ children }: { children?: ReactNode }) {
  return (
    <p className="ip-key">
      <span><i data-part="sold" />Sold</span>
      <span><i data-part="moved" />Moved to another store</span>
      <span><i data-part="left" />Left on the shelf</span>
      <span><i data-part="missing" />Missing</span>
      {children}
    </p>
  )
}

const show = (n: number | null) => (n === null ? "—" : num(n))

/** "7 sold · 2 left · 3 missing", and "360 moved out" when stock went to another store. What it had is under the item's name. */
export function Figures({ figs }: { figs: PlainFigures }) {
  const parts: Array<[string, ReactNode, string?]> = [
    ["sold", show(figs.sold)],
    ["left", show(figs.left)],
    ["missing", show(figs.missing), "missing"],
  ]
  if (figs.movedOut) parts.push(["moved out", num(figs.movedOut), "move"])
  if (figs.movedIn) parts.push(["moved in", `+${num(figs.movedIn)}`, "move"])
  return (
    <span className="ip-nums">
      {parts.map(([word, n, k], i) => (
        <span key={word} data-k={k}>
          {i > 0 ? <span aria-hidden="true"> · </span> : null}
          <b>{n}</b> {word}
        </span>
      ))}
    </span>
  )
}

/** "Had 12 cases", under an item's name; its unit alone when what it had is not known. */
export function hadWords(figs: PlainFigures, unit: Pick<DisplayUnit, "noun" | "one"> | null): string {
  if (!unit) return "No unit yet"
  return figs.had === null ? `In ${unit.noun}` : `Had ${qtyWords(figs.had, unit)}`
}
