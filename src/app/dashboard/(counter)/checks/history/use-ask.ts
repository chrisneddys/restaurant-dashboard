"use client"

import { useState } from "react"
import { useSearchParams } from "next/navigation"
import type { HistoryAsk } from "@/lib/checks/history-view"

export type Ask = HistoryAsk & { month: string | null; view: string; tab: string }

const KEYS = ["store", "at", "day", "kind", "month", "view", "tab"] as const
const FALLBACK: Partial<Record<(typeof KEYS)[number], string>> = { view: "cal", tab: "tasks" }

function read(q: { get: (k: string) => string | null }): Ask {
  return { store: q.get("store"), at: q.get("at"), day: q.get("day"), kind: q.get("kind"), month: q.get("month"), view: q.get("view") ?? "cal", tab: q.get("tab") ?? "tasks" }
}

/**
 * Everything picked on History, in the address, changed in one write with no
 * trip to the server: a reload, a shared link, Back and the store switch in
 * the menu all land on the same check. `useUrlParam` holds one key; a pick
 * here moves four at once.
 */
export function useAsk(): [Ask, (patch: Partial<Ask>) => void] {
  const params = useSearchParams()
  const qs = params.toString()
  const [ask, setAsk] = useState(() => read(params))
  const [seen, setSeen] = useState(qs)
  // Addresses written here that `params` has not caught up with yet.
  const [wrote, setWrote] = useState<string[]>([])
  if (qs !== seen) {
    setSeen(qs)
    // A quick pick can leave `params` a step behind: only an address written elsewhere moves the page.
    if (!wrote.includes(qs)) setAsk(read(params))
    if (wrote.length > 0) setWrote(wrote.slice(wrote.indexOf(qs) + 1))
  }
  const set = (patch: Partial<Ask>) => {
    const next = { ...ask, ...patch }
    setAsk(next)
    const url = new URL(window.location.href)
    for (const k of KEYS) {
      const v = next[k]
      if (!v || v === FALLBACK[k]) url.searchParams.delete(k)
      else url.searchParams.set(k, v)
    }
    url.searchParams.delete("range")
    const to = url.searchParams.toString()
    if (to !== qs) setWrote([...wrote, to])
    window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash)
  }
  return [ask, set]
}
