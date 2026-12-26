"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { openWeek } from "@/lib/counter/actions/this-week"
import type { ThisWeek, WeekStores } from "@/lib/counter/this-week"

const FAILED = "This did not load. Try again."

type Held = { of: ThisWeek; got: Record<string, WeekStores>; failed: Record<string, string> }
const start = (data: ThisWeek): Held => ({ of: data, got: { [data.open]: data.rows }, failed: {} })

/**
 * The picked week's rows at every store. The opening week came with the page;
 * another is read when it is picked, and the one before and after it once the
 * page is idle, so the next tap is quick. New figures from the server (a move,
 * an answer, Refresh) start it over: nothing outlives the figures it was read
 * beside.
 */
export function useWeeks(data: ThisWeek, key: string): { rows: WeekStores | null; error: string | null; again: () => void; got: Record<string, WeekStores> } {
  const [held, setHeld] = useState(() => start(data))
  if (held.of !== data) setHeld(start(data))
  const mine = held.of === data ? held : start(data)
  /** Weeks being read for `data`, so a tap on one already on its way does not ask twice. */
  const asked = useRef<{ of: ThisWeek; keys: Set<string> } | null>(null)

  const read = useCallback(async (week: string) => {
    if (asked.current?.of !== data) asked.current = { of: data, keys: new Set([data.open]) }
    const { keys } = asked.current
    if (keys.has(week)) return
    keys.add(week)
    const r = await openWeek({ week }).catch(() => ({ ok: false as const, error: FAILED }))
    if (!r.ok) keys.delete(week)
    setHeld((h) => {
      if (h.of !== data) return h
      const { [week]: _was, ...failed } = h.failed
      return r.ok ? { ...h, got: { ...h.got, [week]: r.data }, failed } : { ...h, failed: { ...failed, [week]: r.error } }
    })
  }, [data])

  useEffect(() => {
    const judged = (k: string | undefined) => k !== undefined && Object.values(data.weeks.find((w) => w.key === k)?.cells ?? {}).some((c) => c.kind === "done")
    let live = true
    const i = data.weeks.findIndex((w) => w.key === key)
    const next = async () => {
      for (const k of [data.weeks[i - 1]?.key, data.weeks[i + 1]?.key]) if (live && judged(k)) await read(k!)
    }
    if (judged(key)) void read(key)
    const idle = typeof window.requestIdleCallback === "function"
    const id = idle ? window.requestIdleCallback(() => void next(), { timeout: 4000 }) : window.setTimeout(() => void next(), 1500)
    return () => {
      live = false
      if (idle) window.cancelIdleCallback(id)
      else window.clearTimeout(id)
    }
  }, [data, key, read])

  return { rows: mine.got[key] ?? null, error: mine.failed[key] ?? null, again: () => void read(key), got: mine.got }
}
