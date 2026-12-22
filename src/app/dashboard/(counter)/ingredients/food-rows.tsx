"use client"

import { useState, type CSSProperties, type ReactNode } from "react"
import { IntentLink as Link } from "@/components/counter/shell/intent-link"
import { MenuPhoto, useSurfaceHref, type Row } from "@/components/counter"
import { Button } from "@/components/counter/ui"
import { ingredientPhoto } from "@/lib/counter/ingredient-photos"
import { photoFrame } from "@/lib/counter/menu-photos"

/**
 * The picture at the left of a menu, recipe or ingredient row. A dish and an
 * ingredient never share a name in the two photo maps' own spellings, so one
 * lookup serves every list. With no photo: the name's initial on a tile
 * (DESIGN.md "Pictures and motion that explain", rule 1).
 */
export function FoodPic({ name }: { name: string }) {
  const frame = photoFrame(name) ?? ingredientPhoto(name)
  if (frame) return <MenuPhoto frame={frame} alt="" className="fr-pic" />
  return (
    <span className="fr-pic fr-pic--none" aria-hidden="true">
      {name.trim().charAt(0).toUpperCase()}
    </span>
  )
}

/** A name with its picture before it, for a table's first cell. `children` replaces the plain words (a link). */
export function FoodName({ name, children }: { name: string; children?: ReactNode }) {
  return (
    <span className="fr-name">
      <FoodPic name={name} />
      <span>{children ?? name}</span>
    </span>
  )
}

/** The same table rows with a picture before the name in column `key`. */
export function withPhotos(rows: Row[], key: string): Row[] {
  return rows.map((r) => {
    const cell = r.cells[key]
    if (typeof cell === "string") return { ...r, cells: { ...r.cells, [key]: { v: <FoodName name={cell} /> } } }
    if (cell && typeof cell === "object" && "v" in cell && typeof cell.v === "string") {
      return { ...r, cells: { ...r.cells, [key]: { ...cell, v: <FoodName name={cell.v} /> } } }
    }
    return r
  })
}

/** What a table cell says, whether it is a bare string or `{ v, cls }`. */
export function cellText(cell: Row["cells"][string]): string {
  if (typeof cell === "string") return cell
  if (cell && typeof cell === "object" && "v" in cell && typeof cell.v === "string") return cell.v
  return "—"
}

/** The dollars a formatted figure prints, for a bar's length only. `null` for a dash. */
export function dollarsIn(text: string): number | null {
  const m = /\d[\d,]*(\.\d+)?/.exec(text)
  return m ? Number(m[0].replace(/,/g, "")) : null
}

export interface FoodRow {
  key: string
  href?: string
  /** The invoice's own name: finds the photo. */
  invoiceName: string
  name: string
  detail: string
  middle: ReactNode
  amount: string
  note: string
  tone?: "up" | "down"
}

/** Rows shown before "Show all" (DESIGN.md "Page layout", rule 5). */
const ROWS_FIRST = 8

/** Open rows: photo, name and a grey line, a drawing, the money. The whole row opens the ingredient. */
export function FoodRows({ rows, label }: { rows: FoodRow[]; label: string }) {
  const href = useSurfaceHref()
  const [all, setAll] = useState(false)
  const shown = all ? rows : rows.slice(0, ROWS_FIRST)
  return (
    <div className="fr">
      <ul className="fr__list" aria-label={label}>
        {shown.map((r, i) => {
          const body = (
            <>
              <FoodPic name={r.invoiceName} />
              <span className="fr__nm">
                <b>{r.name}</b>
                <small>{r.detail}</small>
              </span>
              <span className="fr__mid">{r.middle}</span>
              <span className="fr__amt" data-tone={r.tone}>
                <b>{r.amount}</b>
                <small>{r.note}</small>
              </span>
            </>
          )
          return (
            <li key={r.key} style={{ "--i": i % ROWS_FIRST } as CSSProperties}>
              {r.href ? (
                <Link className="fr__row" href={href(r.href)}>
                  {body}
                </Link>
              ) : (
                <span className="fr__row">{body}</span>
              )}
            </li>
          )
        })}
      </ul>
      {rows.length > ROWS_FIRST ? (
        <Button onClick={() => setAll((v) => !v)}>{all ? "Show fewer" : `Show all ${rows.length}`}</Button>
      ) : null}
    </div>
  )
}
