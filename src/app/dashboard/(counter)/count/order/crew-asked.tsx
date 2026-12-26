"use client"

import { levelWords } from "@/lib/checks/supply-words"
import type { AskedRow, OrderStoreView, StoreOrder } from "@/lib/counter/order-page"
import { Acts, Btn, BtnLink, Fact, StoreBadge } from "../kit/bits"
import { CardView } from "../kit/board"
import { Photo } from "../photo"
import { useInv } from "../inventory-ui"

/**
 * What crew wrote they are out of, missing or low on, in their words. Each is
 * an open alert, so either answer also takes it off Needs you.
 */
export function AskedCard({ asked: a, at, order, from, onBack, onClose }: { asked: AskedRow; at: OrderStoreView; order: StoreOrder | null; from: -1 | 0 | 1; onBack?: () => void; onClose: (how: "ordered" | "no") => void }) {
  const to = useInv()
  const line = order?.lines.find((l) => l.id === a.ingredientId)
  return (
    <CardView at={a.alertId} from={from} onBack={onBack} lead={<StoreBadge store={at.store} />} title={a.name} sub={`${at.store.name}, ${levelWords(a.level)}`}>
      <div className="ino-top">
        <Photo rawName={a.rawName} name={a.name} ingredientId={a.ingredientId ?? undefined} hasPhoto={a.hasPhoto} lg />
        <p>&ldquo;{a.quote}&rdquo;<small>{[a.by, a.when].filter(Boolean).join(", ")}</small></p>
      </div>
      {a.last ? <Fact title="Last inventory" sub={a.last.day} end={a.last.left} /> : null}
      {order && line ? <Fact title={`On the ${order.vendor ?? "no vendor"} order to send`} sub="From the inventory and what sold since" end={line.order} /> : null}
      <Acts>
        <Btn go onClick={() => onClose("ordered")} aria-label={`${a.name} at ${a.store}: ordered`}>Ordered</Btn>
        <Btn onClick={() => onClose("no")} aria-label={`${a.name} at ${a.store}: not needed`}>Not needed</Btn>
        {order ? <BtnLink quiet href={to("/dashboard/count/order", { store: a.storeId, open: order.key })}>See the order</BtnLink> : null}
      </Acts>
    </CardView>
  )
}
