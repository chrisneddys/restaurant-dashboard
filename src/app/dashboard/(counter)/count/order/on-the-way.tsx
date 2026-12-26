"use client"

import type { CSSProperties } from "react"
import { invoiceHref } from "@/lib/counter/links"
import { num } from "@/lib/counter/inventory-plain"
import { billedSay, sentState, sentSteps, things, type OrderStoreView, type SentOrderView } from "@/lib/counter/order-page"
import { Acts, Btn, BtnLink, Fact, ListHead, StoreBadge } from "../kit/bits"
import { CardView } from "../kit/board"
import { Icon } from "../kit/icons"
import { Photo } from "../photo"
import { useInv } from "../inventory-ui"

/** One sent order: how far along it is, and each item as ordered beside as billed. */
export function SentCard({ sent: s, at, from, onBack, onCopy, onUndo }: { sent: SentOrderView; at: OrderStoreView; from: -1 | 0 | 1; onBack?: () => void; onCopy: (s: SentOrderView) => void; onUndo: () => void }) {
  const to = useInv()
  const state = sentState(s)
  const { steps, reach } = sentSteps(s)
  const billed = s.state === "billed"
  const more =
    s.state === "late" ? "It should have come by now, so its items are back on the list to send."
    : s.state === "way" ? (s.due ? `It should come ${s.due}. Its items are off the list to send until then.` : "Its items are off the list to send until the bill comes.")
    : s.differs.length > 0 ? "" : "It is the same as you ordered."
  return (
    <CardView at={s.id} from={from} onBack={onBack} lead={<StoreBadge store={at.store} />} title={s.vendor} sub={`${at.store.name}, ${things(s.items.length, "item")}`}>
      <p className="ino-say"><b className={state.tone}>{state.words}.</b> {more}</p>
      {s.differs.length > 0 ? <ul className="ino-diff">{s.differs.map((d) => <li key={d}>{d}</li>)}</ul> : null}
      <ol className="ino-tr" style={{ "--p": reach } as CSSProperties}>
        {steps.map((x) => (
          <li key={x.label} data-mark={x.mark ?? undefined}>
            <span>{x.mark === "done" ? <Icon name="tick" /> : x.mark === "bad" ? <Icon name="cross" /> : null}</span>
            <b>{x.label}{x.mark === null ? <span className="sr-only">, not yet</span> : null}</b>
            {x.day ? <small>{x.day}</small> : null}
          </li>
        ))}
      </ol>
      <ListHead aside={billed ? "Ordered, then billed" : "Ordered"}>What you ordered</ListHead>
      {s.items.map((i, d) => {
        const off = billedSay(i)
        return (
          <Fact
            key={i.id}
            d={d}
            lead={<Photo rawName={i.rawName} name={i.name} ingredientId={i.id} hasPhoto={i.hasPhoto} lg />}
            title={i.name}
            sub={off ? <span className={i.how === "unsure" ? "warn" : "bad"}>{off}</span> : undefined}
            end={i.billed === null ? num(i.qty) : <>{num(i.qty)}, <span className={i.how === "differs" ? "bad" : undefined}>{num(i.billed)}</span></>}
            endSub={i.qty === 1 && (i.billed ?? 1) === 1 ? i.buy.one : i.buy.noun}
          />
        )
      })}
      <Acts>
        {s.bills.map((b) => <BtnLink key={b.id} go={s.differs.length > 0} href={to(invoiceHref(b.id))}>{s.bills.length > 1 ? `Open the bill of ${b.day}` : "Open the bill"}</BtnLink>)}
        {billed ? null : <Btn icon="copy" onClick={() => onCopy(s)}>Copy the order</Btn>}
        {billed ? null : <Btn quiet aria-label={`Undo the ${s.vendor} order of ${s.sent}`} onClick={onUndo}>Undo, it was not sent</Btn>}
      </Acts>
    </CardView>
  )
}
