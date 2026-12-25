"use client"

import { useEffect, useRef, useState, useTransition } from "react"
import { clearAlerts, undoClearAlerts } from "@/lib/counter/actions/alert"
import type { ClearAlertsScope } from "@/app/actions/alerts/inbox-actions"

/** How long "Cleared 12 · Undo" stays up after a clear. */
const UNDO_MS = 10_000

type ClearAlertsState =
  | { step: "idle" }
  | { step: "confirm" }
  | { step: "saving" }
  | { step: "cleared"; ids: string[]; at: string }
  | { step: "failed" }

/**
 * "Clear all" on Needs you, shared by the desk and the phone so the two make
 * the same decision in the same three steps: ask, confirm, then offer Undo.
 *
 * The desk passes the ids behind the rows it shows, so its confirm counts
 * exactly what is cleared. The phone draws six rows of a longer list, so it
 * passes its store and the server re-derives the open rows; its count is the
 * inbox's own open tally, not the six.
 */
export function useClearAlerts(scope: ClearAlertsScope) {
  const [state, setState] = useState<ClearAlertsState>({ step: "idle" })
  const [, startTransition] = useTransition()
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const stopTimer = () => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
  }
  useEffect(() => stopTimer, [])

  const ask = () => {
    stopTimer()
    setState({ step: "confirm" })
  }
  const cancel = () => setState({ step: "idle" })

  /*
   * A thrown action (a dropped connection, a database error) lands on
   * "failed" like a refused one, never on a "Saving…" with no way out.
   */
  const confirm = () => {
    setState({ step: "saving" })
    startTransition(async () => {
      try {
        const r = await clearAlerts(scope)
        if (!r.ok) {
          setState({ step: "failed" })
          return
        }
        setState({ step: "cleared", ids: r.ids, at: r.at })
        timer.current = setTimeout(() => setState({ step: "idle" }), UNDO_MS)
      } catch {
        setState({ step: "failed" })
      }
      // No router.refresh(): clearAlerts revalidates /dashboard/alerts and /m/alerts and busts the rail's count tag.
    })
  }

  const undo = () => {
    if (state.step !== "cleared") return
    const { ids, at } = state
    stopTimer()
    setState({ step: "saving" })
    startTransition(async () => {
      try {
        const r = await undoClearAlerts(ids, at)
        setState(r.ok ? { step: "idle" } : { step: "failed" })
      } catch {
        setState({ step: "failed" })
      }
      // No router.refresh(): undoClearAlerts revalidates both inbox pages and the rail's count, like the clear.
    })
  }

  return { state, ask, cancel, confirm, undo }
}

/** "Clear 12 at this store?" or "Clear 12 at every store, including 3 serious?" */
export function clearQuestion(total: number, critical: number, storeId: string | null): string {
  const where = storeId === null ? "at every store" : "at this store"
  return critical > 0 ? `Clear ${total} ${where}, including ${critical} serious?` : `Clear ${total} ${where}?`
}
