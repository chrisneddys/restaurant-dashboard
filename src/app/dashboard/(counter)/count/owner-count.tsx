"use client"

import { useMemo, type ReactNode } from "react"
import { IntentLink as Link } from "@/components/counter/shell/intent-link"
import { useRouter, useSearchParams } from "next/navigation"
import { useSurfaceHref } from "@/components/counter"
import { COUNT_TEXT, CountFlow, type CountApi } from "@/components/count-flow/count-flow"
import { countBoxes, countName, countPhoto, type CrewCountView } from "@/lib/checks/count-view"
import { changeCountItem, finishCount, loadCountView, saveCountItem, setCountWeek, startCount } from "@/lib/counter/actions/count"
import type { WalkData } from "@/lib/counter/adapters/count"
import { COUNT_CLOSED, COUNT_MOVED, OWNER_SIGNED_OUT } from "@/lib/inventory/count-closed"
import { WEEK_DONE } from "@/lib/inventory/count-week-text"
import { CHANGE_CLOSED } from "@/lib/inventory/count-changes"
import { shortStoreName } from "@/lib/checks/names"
import { CountWalk } from "./count-walk"

/**
 * The owner's count, on the same screens a crew member counts on with a PIN
 * (`CountFlow`): one item per screen, its picture, cases then what is inside,
 * quarters for an open one. Desk and phone both use it. The only difference
 * from the crew page is who is asking: here the three calls are the owner's
 * server actions, so the same checks and the same arithmetic apply.
 *
 * Picking a store, when there is more than one and none was chosen, is still
 * the older walk's first screen.
 */
const SIGNED_OUT = OWNER_SIGNED_OUT

export function OwnerCount({ data, base }: { data: WalkData; base: "/dashboard/count" | "/m/count" }) {
  const router = useRouter()
  const href = useSurfaceHref()
  const storeId = data.store.id
  // "Finish it" on Inventory's This week opens an entered inventory at its last step.
  const finish = useSearchParams().get("finish") === "1"

  const initial = useMemo<CrewCountView>(
    () => ({
      storeName: data.store.name,
      weekDone: data.weekDone,
      week: data.week,
      countId: data.weekDone ? null : (data.count?.id ?? null),
      items: data.items.map((it) => ({
        id: it.id,
        name: countName(it.fullName),
        area: it.area,
        areaLabel: it.areaLabel,
        photo: countPhoto(it.fullName),
        boxes: countBoxes(it.layers),
        values: it.values,
      })),
    }),
    [data],
  )

  const api = useMemo<CountApi>(
    () => ({
      save: async ({ countId, countItemId, values, was, requestId, unanswered, week }) => {
        let id = countId
        if (!id) {
          const opened = await startCount(storeId, week ?? null)
          if (!opened.ok || !opened.id) {
            const error = opened.ok ? "That didn't save. Try again." : opened.error
            return { ok: false, error, weekDone: error === WEEK_DONE, signedOut: error === SIGNED_OUT }
          }
          id = opened.id
        }
        const r = await saveCountItem({ countId: id, countItemId, values, ...(was !== undefined ? { was } : {}), ...(requestId ? { requestId } : {}), ...(unanswered?.length ? { unanswered } : {}) })
        if (r.ok) return { ok: true, countId: id }
        return { ok: false, error: r.error, closed: r.error === COUNT_CLOSED, weekDone: r.error === WEEK_DONE, signedOut: r.error === SIGNED_OUT, moved: r.error === COUNT_MOVED }
      },
      finish: async (countId) => {
        const r = await finishCount(countId)
        if (r.ok) return { ok: true }
        return { ok: false, error: r.error, closed: r.error === COUNT_CLOSED, weekDone: r.error === WEEK_DONE, signedOut: r.error === SIGNED_OUT }
      },
      refresh: async () => {
        const r = await loadCountView(storeId)
        if (r.ok) return r.view
        return r.error === SIGNED_OUT ? "signed-out" : null
      },
      change: async (input) => {
        const r = await changeCountItem(input)
        if (r.ok) return { ok: true }
        return { ok: false, error: r.error, closed: r.error === CHANGE_CLOSED, signedOut: r.error === SIGNED_OUT, moved: r.error === COUNT_MOVED }
      },
      setWeek: async (countId, week) => {
        const r = await setCountWeek(countId, week)
        if (r.ok) return r
        return { ok: false, error: r.error, closed: r.error === COUNT_CLOSED, weekDone: r.error === WEEK_DONE, signedOut: r.error === SIGNED_OUT }
      },
    }),
    [storeId],
  )

  if (!data.picked) return <CountWalk data={data} base={base} />

  const after: ReactNode = (
    <div className="ckn__after">
      <Link className="ckc__btn" href={href(`/dashboard/count/store/${storeId}?tab=order`)}>See what to order next</Link>
      <Link className="ckc__btn ckc__btn--ghost" href={href(`/dashboard/count/store/${storeId}`)}>How it adds up</Link>
    </div>
  )

  return (
    <div className="ckn ckn--owner">
      {data.stores.length > 1 && (
        <div className="stk-store">
          <b>{shortStoreName(data.store.name)}</b>
          <Link className="ckn__switch" href={`${base}/walk`}>Change store</Link>
        </div>
      )}
      <CountFlow
        key={storeId}
        t={COUNT_TEXT.en}
        firstName=""
        initial={initial}
        api={api}
        doneExtra={after}
        emptyExtra={<Link className="ckc__btn" href={href("/dashboard/count/setup")}>Set up the count list</Link>}
        onSignedOut={() => router.refresh()}
        startAtReview={finish}
      />
    </div>
  )
}
