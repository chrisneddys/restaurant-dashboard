"use client"

import { useState } from "react"
import { closeAlertRow } from "@/lib/counter/actions/alert"
import { markOrderSent, undoOrderSent } from "@/lib/counter/actions/sent-orders"
import { saveVendorDays } from "@/lib/counter/actions/vendor-days"
import { orderText, startQty, type AskedRow, type OrderLine, type OrderPage, type SentOrderView, type StoreOrder } from "@/lib/counter/order-page"
import { normalizeVendorName } from "@/lib/vendor-normalize"
import { useSay } from "../kit/bits"

/** Only the amounts changed by hand, by store and item; the rest follow the draft. */
export type Amounts = Record<string, number>
export const amountKey = (o: Pick<StoreOrder, "storeId">, l: Pick<OrderLine, "id">) => `${o.storeId}:${l.id}`

type Answer = { ok: true } | { ok: false; error: string }
/** An answer in words goes on screen as it is; a code or a lost connection gets plain words. */
const wrong = (error: string) => (/\s/.test(error) ? error : "That didn\u2019t save. Try again.")
const tried = <T extends { ok: true }>(work: Promise<T | { ok: false; error: string }>) => work.catch(() => ({ ok: false as const, error: "network" }))

/** A closed phone card takes this long to leave; words said before that would leave with it. */
const CARD_LEAVES_MS = 260

/**
 * What can be done on To order. A row dealt with goes at once: it is out of
 * the list while it saves and until the refreshed page (`page`) lands, which
 * then says what is true. A save that fails puts it back and says so.
 */
export function useOrders({ page, amounts: [qty, setQty], single }: { page: OrderPage; amounts: [Amounts, (f: (a: Amounts) => Amounts) => void]; single: boolean }) {
  const say = useSay()
  const [gone, setGone] = useState<Record<string, { page: OrderPage; busy: boolean }>>({})
  const drop = <T,>(all: Record<string, T>, keys: ReadonlyArray<string>) => Object.fromEntries(Object.entries(all).filter(([k]) => !keys.includes(k)))
  const storeName = (id: string) => page.stores.find((s) => s.store.id === id)?.store.name ?? ""

  const qtyOf = (o: StoreOrder, l: OrderLine) => qty[amountKey(o, l)] ?? startQty(l)

  /** Hides `key` while `work` saves. */
  const doing = async <T extends { ok: true }>(key: string, work: () => Promise<T | { ok: false; error: string }>): Promise<T | null> => {
    setGone((g) => ({ ...g, [key]: { page, busy: true } }))
    const [r] = await Promise.all([tried(work()), new Promise((done) => setTimeout(done, single ? CARD_LEAVES_MS : 0))])
    if (r.ok) {
      setGone((g) => ({ ...g, [key]: { page, busy: false } }))
      return r
    }
    setGone((g) => drop(g, [key]))
    say(wrong(r.error), { bad: true })
    return null
  }

  const copyText = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text)
      say(`Copied the ${what}. Paste it in a text or an email.`)
    } catch {
      say("Couldn\u2019t copy it. Try again.", { bad: true })
    }
  }

  return {
    qtyOf,
    isGone: (key: string) => (gone[key] ? gone[key].busy || gone[key].page === page : false),
    step: (o: StoreOrder, l: OrderLine, d: number) => setQty((q) => ({ ...q, [amountKey(o, l)]: Math.max(0, (q[amountKey(o, l)] ?? startQty(l)) + d) })),
    copy: (o: StoreOrder) => copyText(orderText(o.vendor ?? "Other", storeName(o.storeId), o.lines.map((l) => ({ name: l.name, qty: qtyOf(o, l), unit: l.buy }))), o.vendor ? `${o.vendor} order` : "list"),
    copySent: (s: SentOrderView) => copyText(orderText(s.vendor, storeName(s.storeId), s.items.map((i) => ({ name: i.name, qty: i.qty, unit: i.buy }))), `${s.vendor} order`),

    /** "I sent it", with the amounts on the screen. Undo brings the order back with those amounts. */
    send: async (o: StoreOrder & { vendor: string }) => {
      const lines = o.lines.flatMap((l) => (qtyOf(o, l) > 0 ? [{ id: l.id, qty: qtyOf(o, l) }] : []))
      const keys = lines.map((l) => amountKey(o, l))
      const typed = Object.fromEntries(Object.entries(qty).filter(([k]) => keys.includes(k)))
      const r = await doing(o.key, () => markOrderSent({ storeId: o.storeId, vendor: o.vendor, lines }))
      if (!r) return
      // Sent amounts are done with: the next draft of these items starts from its own.
      setQty((q) => drop(q, keys))
      say(`${o.vendor} for ${storeName(o.storeId)} marked as sent`, {
        undo: async () => {
          const back = await tried(undoOrderSent({ id: r.id }))
          if (!back.ok) return say(wrong(back.error), { bad: true })
          setQty((q) => ({ ...typed, ...q }))
          setGone((g) => drop(g, [o.key]))
          say(`${o.vendor} for ${storeName(o.storeId)} is back on the list`)
        },
      })
    },

    /** Marked by mistake: off On the way, and its items can be ordered again. */
    undo: async (s: SentOrderView) => {
      if (await doing(s.id, () => undoOrderSent({ id: s.id }))) say(`${s.vendor} for ${storeName(s.storeId)} is back on the list to send`)
    },

    close: async (a: AskedRow, how: "ordered" | "no") => {
      const work = (): Promise<Answer> => (how === "ordered" ? closeAlertRow([a.alertId], "acknowledge", "Ordered") : closeAlertRow([a.alertId], "dismiss"))
      if (await doing(a.alertId, work)) say(how === "ordered" ? `${a.name} for ${a.store} marked as ordered` : `${a.name} for ${a.store} marked as not needed`)
    },

    /** New days are a new draft for this vendor at every store, so amounts typed for it start over. */
    saveDays: async (vendor: string, days: number): Promise<string | null> => {
      const r = await tried(saveVendorDays({ vendor, days }))
      if (!r.ok) return wrong(r.error)
      const same = page.orders.filter((o) => o.vendor !== null && normalizeVendorName(o.vendor) === normalizeVendorName(vendor))
      setQty((q) => drop(q, same.flatMap((o) => o.lines.map((l) => amountKey(o, l)))))
      say("Saved for every store")
      return null
    },
  }
}

export type Orders = ReturnType<typeof useOrders>
