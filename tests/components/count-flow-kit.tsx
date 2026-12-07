/**
 * A pretend store for the count screens' tests: six items in three rooms and
 * an `api` that keeps what is saved the way the server would, so a screen is
 * tested against the same answers a phone gets.
 */
import { vi } from "vitest"
import type { CrewCountItem, CrewCountView } from "@/lib/checks/count-view"
import type { CountApi } from "@/components/count-flow/count-flow"

const box = (label: string, holds: string | null = null, quarters = false) => ({ label, holds, quarters })
const item = (id: string, name: string, area: string, areaLabel: string, boxes: CrewCountItem["boxes"]): CrewCountItem => ({
  id, name, area, areaLabel, photo: null, boxes, values: null,
})

export const ITEMS: CrewCountItem[] = [
  item("fries", "Fries", "frozen", "Frozen", [box("Cases", "6 Bags"), box("Bags")]),
  item("rolls", "Potato rolls", "frozen", "Frozen", [box("Cases", "9 Bags"), box("Bags")]),
  item("beef", "Ground beef", "fridge", "Refrigeration", [box("Cases", null, true), box("Trays of patties", null, true)]),
  item("lettuce", "Lettuce", "fridge", "Refrigeration", [box("Cases", "12 Heads"), box("Heads")]),
  item("coke", "Mexican Coke", "drinks", "Drinks", [box("Cases", "24 Bottles"), box("Bottles")]),
  item("syrup", "Coke syrup", "drinks", "Drinks", [box("Boxes")]),
]

export type Pretend = ReturnType<typeof pretend>

/** `saved` is what is already counted; `sent` makes it this week's finished count. */
export function pretend(opts: { saved?: Record<string, number[]>; sent?: boolean; open?: boolean } = {}) {
  const state = {
    saved: { ...(opts.saved ?? {}) } as Record<string, number[]>,
    countId: opts.saved || opts.open ? "count1" : (null as string | null),
    sent: Boolean(opts.sent),
    changed: [] as string[],
    applied: [] as string[],
    /** The numbers as sent, for items changed since (null: not entered then). */
    asSent: {} as Record<string, number[] | null>,
  }
  const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
  const view = (): CrewCountView => ({
    storeName: "Glendale",
    weekDone: state.sent ? { by: "Levon Gambaryan", day: "Sun Dec 6", date: "2026-12-06", countId: "count1" } : null,
    countId: state.sent ? null : state.countId,
    items: ITEMS.map((i) => ({ ...i, values: state.saved[i.id] ?? null, ...(state.changed.includes(i.id) ? { changed: true, sent: state.asSent[i.id] ?? null } : {}) })),
  })
  const api = {
    save: vi.fn<CountApi["save"]>(async ({ countItemId, values, was, requestId }) => {
      if (state.sent) return { ok: false, error: "This inventory is already finished", closed: true }
      const cur = state.saved[countItemId] ?? null
      // As the server decides it: a request it has applied is known by its id,
      // and anything else must land on exactly what the phone saw.
      if (was !== undefined) {
        if (requestId && state.applied.includes(requestId)) return { ok: true, countId: state.countId ?? "count1" }
        if (values === null && cur === null) return { ok: true, countId: state.countId ?? "count1" }
        if (!same(cur, was)) return { ok: false, error: "moved", moved: true }
      }
      // Only the request that last wrote is remembered; a write without an id clears it.
      state.applied = was !== undefined && requestId ? [requestId] : []
      state.countId = state.countId ?? "count1"
      if (values === null) delete state.saved[countItemId]
      else state.saved[countItemId] = values
      return { ok: true, countId: state.countId }
    }),
    finish: vi.fn<CountApi["finish"]>(async () => {
      state.sent = true
      return { ok: true }
    }),
    refresh: vi.fn<CountApi["refresh"]>(async () => view()),
    change: vi.fn<NonNullable<CountApi["change"]>>(async ({ countItemId, values, was, requestId }) => {
      if (requestId && state.applied.includes(requestId)) return { ok: true }
      if (!same(state.saved[countItemId] ?? null, was)) return { ok: false, error: "moved", moved: true }
      state.applied = requestId ? [requestId] : []
      state.saved[countItemId] = values
      state.changed.push(countItemId)
      return { ok: true }
    }),
  }
  return { state, api, view }
}
