"use client"

import { useState } from "react"
import { IntentLink as Link } from "@/components/counter/shell/intent-link"
import { Button, Card, Notice, Status, useAct, useLeaving } from "@/components/counter/ui"
import { closeAlertRow } from "@/lib/counter/actions/alert"
import { levelWords, type SupplyRow } from "@/lib/checks/supply-words"
import { Photo, useInv } from "./inventory-ui"

/** Rows before "Show all" (DESIGN.md "Page layout": a list stops at five to eight). */
const SHOWN = 5

/** A closed flag that crew raise again is the same alert with new words: it shows again. */
const rowKey = (r: SupplyRow) => `${r.alertId}:${r.level}:${r.when}`

/**
 * What crew wrote they are out of, missing or low on (owner's ask,
 * 2026-12-24), found in their store check messages. On the Inventory home for
 * every store, and on top of one store's To order. Each row is an open alert,
 * so Ordered or Not needed here also takes it off Needs you. Draws nothing
 * when there is nothing.
 */
export function CrewSaid({ rows, oneStore = false }: { rows: ReadonlyArray<SupplyRow>; oneStore?: boolean }) {
  const { act, stateOf, busy, error } = useAct()
  const { mark, keep, isLeaving } = useLeaving()
  const [all, setAll] = useState(false)
  const to = useInv()
  const open = rows.filter((r) => !isLeaving(rowKey(r)))
  if (open.length === 0 && !error) return null
  const shown = all ? open : open.slice(0, SHOWN)

  const close = (r: SupplyRow, how: "ordered" | "no") =>
    act(
      `${how}:${r.alertId}`,
      () => (how === "ordered" ? closeAlertRow([r.alertId], "acknowledge", "Ordered") : closeAlertRow([r.alertId], "dismiss")),
      { optimistic: () => mark(rowKey(r)), onDone: () => keep(rowKey(r)) },
    )

  return (
    <Card className="ip-said">
      <h3 className="ip-said__title">Crew say you need</h3>
      <ul className="ip-said__list">
        {shown.map((r) => (
          <li key={r.alertId} className="ip-said__row">
            <Photo rawName={r.rawName} name={r.name} ingredientId={r.ingredientId ?? undefined} hasPhoto={r.hasPhoto} />
            <div className="ip-said__main">
              <span className="ip-said__top">
                {r.ingredientId ? (
                  <Link className="ip-said__name" href={to(`/dashboard/count/item/${r.ingredientId}`, { store: r.storeId })}>{r.name}</Link>
                ) : (
                  <span className="ip-said__name">{r.name}</span>
                )}
                <Status tone={r.level === "low" ? "warn" : "bad"}>{levelWords(r.level)}{oneStore ? "" : ` at ${r.store}`}</Status>
              </span>
              <span className="ip-said__quote">“{r.quote}”</span>
              <span className="ip-said__who">{r.by}, {r.when}</span>
            </div>
            <div className="ip-said__act">
              <Button disabled={busy} state={stateOf(`ordered:${r.alertId}`)} aria-label={`${r.name} at ${r.store}: ordered`} onClick={() => close(r, "ordered")}>Ordered</Button>
              <Button variant="quiet" disabled={busy} state={stateOf(`no:${r.alertId}`)} aria-label={`${r.name} at ${r.store}: not needed`} onClick={() => close(r, "no")}>Not needed</Button>
            </div>
          </li>
        ))}
      </ul>
      {open.length > shown.length ? <Button variant="quiet" onClick={() => setAll(true)}>Show all {open.length}</Button> : null}
      {error ? <Notice tone="bad">That did not save. Try again.</Notice> : null}
    </Card>
  )
}
