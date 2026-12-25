"use client"

import { useState } from "react"
import { IntentLink as Link } from "@/components/counter/shell/intent-link"
import { Button, Card, Status, useAct } from "@/components/counter/ui"
import { undoOrderSent } from "@/lib/counter/actions/sent-orders"
import { listWords } from "@/lib/counter/bought-vs-sold-words"
import type { SentView } from "@/lib/counter/sent-orders"
import { useInv } from "../inventory-ui"

/** Rows before "Show all" (DESIGN.md "Page layout"). */
const SHOWN = 3

/** The orders marked as sent, on top of To order: on the way, or what the bill that came has different. */
export function SentOrders({ sent, onChange }: { sent: ReadonlyArray<SentView>; onChange: () => void }) {
  const [all, setAll] = useState(false)
  const { act, stateOf, busy, error } = useAct()
  const to = useInv()
  if (sent.length === 0) return null
  return (
    <Card className="ip-said">
      <h3 className="ip-said__title">Orders you sent</h3>
      <ul className="ip-said__list">
        {(all ? sent : sent.slice(0, SHOWN)).map((s) => (
          <li key={s.id} className="ip-said__row">
            <div className="ip-said__main">
              <span className="ip-said__top">
                <span className="ip-said__name">{s.vendor}, {s.sent}</span>
                <Status tone={s.state === "way" ? "good" : s.state === "late" || s.differs.length ? "warn" : "good"}>
                  {s.state === "way" ? "On the way" : s.state === "late" ? "No bill yet" : s.differs.length ? "Check the bill" : "Bill matches"}
                </Status>
              </span>
              {s.state === "billed"
                ? s.differs.map((d) => <span key={d} className="ip-said__quote">{d}</span>)
                : (
                  <span className="ip-said__quote">
                    {s.state === "late" ? "It should have come by now, so its items are back on the list below: " : ""}{listWords(s.items.map((i) => i.name))}
                  </span>
                )}
              {s.bills.map((b) => <Link key={b.id} className="ip-said__who" href={to(`/dashboard/invoices/${b.id}`)}>Open the bill of {b.day}</Link>)}
            </div>
            {s.state === "billed" ? null : (
              <div className="ip-said__act">
                <Button variant="quiet" disabled={busy} state={stateOf(s.id)} aria-label={`Undo the ${s.vendor} order of ${s.sent}`} onClick={() => act(s.id, () => undoOrderSent({ id: s.id }), { onDone: onChange })}>Undo</Button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {sent.length > SHOWN && !all ? <Button variant="quiet" onClick={() => setAll(true)}>Show all {sent.length}</Button> : null}
      {error ? <p className="ih-status" data-tone="bad" role="alert">That didn&rsquo;t save. Try again.</p> : null}
    </Card>
  )
}
