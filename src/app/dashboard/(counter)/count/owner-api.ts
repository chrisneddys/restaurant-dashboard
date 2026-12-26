import { countBoxes, countName, countPhoto, type CrewCountView } from "@/lib/checks/count-view"
import { farFromLast } from "@/lib/checks/count-far"
import { changeCountItem, finishCount, loadCountView, saveCountItem, setCountWeek, startCount } from "@/lib/counter/actions/count"
import type { WalkData } from "@/lib/counter/adapters/count"
import { COUNT_CLOSED, COUNT_MOVED, OWNER_SIGNED_OUT } from "@/lib/inventory/count-closed"
import { CHANGE_CLOSED } from "@/lib/inventory/count-changes"
import { REFUSALS } from "@/lib/inventory/count-refusals"
import { WEEK_DONE } from "@/lib/inventory/count-week-text"
import type { CrewCountApi } from "@/app/checks/[code]/inventory/count-sync"

/** The walk the page already loaded, as the inventory screens take it: no amount from last time, no cost. */
export function viewOf(data: WalkData): CrewCountView {
  return {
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
  }
}

/** What the server's answer means to the screens, by the words it refused with. */
const refused = (error: string) => ({
  ok: false as const,
  error,
  closed: error === COUNT_CLOSED || error === CHANGE_CLOSED,
  weekDone: error === WEEK_DONE,
  signedOut: error === OWNER_SIGNED_OUT,
  moved: error === COUNT_MOVED,
  // Its own trouble, not a no: it goes again by itself.
  again: error === REFUSALS.saveFailed || error === REFUSALS.finishFailed || error === REFUSALS.tryAgain,
})

/**
 * The calls the inventory screens make, as the owner's server actions: the
 * same checks and the same arithmetic as the crew's routes. "Far from last
 * time" is answered here from what the page loaded.
 */
export function ownerApi(data: WalkData): CrewCountApi {
  const storeId = data.store.id
  return {
    save: async ({ countId, countItemId, values, was, requestId, unanswered, week }) => {
      let id = countId
      if (!id) {
        const opened = await startCount(storeId, week ?? null)
        if (!opened.ok || !opened.id) return refused(opened.ok ? REFUSALS.saveFailed : opened.error)
        id = opened.id
      }
      const r = await saveCountItem({ countId: id, countItemId, values, ...(was !== undefined ? { was } : {}), ...(requestId ? { requestId } : {}), ...(unanswered?.length ? { unanswered } : {}) })
      return r.ok ? { ok: true, countId: id } : refused(r.error)
    },
    finish: async (countId) => {
      const r = await finishCount(countId)
      return r.ok ? { ok: true } : refused(r.error)
    },
    refresh: async () => {
      const r = await loadCountView(storeId)
      return r.ok ? r.view : r.error === OWNER_SIGNED_OUT ? "signed-out" : null
    },
    change: async (input) => {
      const r = await changeCountItem(input)
      return r.ok ? { ok: true } : refused(r.error)
    },
    setWeek: async (countId, week) => {
      const r = await setCountWeek(countId, week)
      return r.ok ? r : refused(r.error)
    },
    far: async (_countId, id, values) => {
      const item = data.items.find((i) => i.id === id)
      return item ? farFromLast(item.layers, values, item.last?.values) : null
    },
  }
}
