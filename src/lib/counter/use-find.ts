"use client"

import { useEffect, useState } from "react"
import type { FoundGroup } from "@/lib/counter/adapters/find"

/** Long enough to skip the letters in the middle of a word, short enough not to be felt. */
const WAIT_MS = 160
const MIN = 2

type Found = { groups: FoundGroup[]; state: "idle" | "looking" | "done" | "failed" }

/**
 * Records matching what is typed. The last answer stays up while the next one
 * is on its way, so the list does not blink between letters.
 */
export function useFind(typed: string, on = true): Found {
  const q = typed.trim().toLowerCase()
  const active = on && q.length >= MIN
  const [answer, setAnswer] = useState<{ q: string; groups: FoundGroup[]; failed: boolean }>({ q: "", groups: [], failed: false })

  useEffect(() => {
    if (!active) return
    const ac = new AbortController()
    const timer = setTimeout(() => {
      fetch(`/api/find?q=${encodeURIComponent(q)}`, { signal: ac.signal })
        .then(async (res) => {
          if (!res.ok) throw new Error(String(res.status))
          const body = (await res.json()) as { groups: FoundGroup[] }
          setAnswer({ q, groups: body.groups, failed: false })
        })
        .catch(() => {
          if (!ac.signal.aborted) setAnswer({ q, groups: [], failed: true })
        })
    }, WAIT_MS)
    return () => {
      clearTimeout(timer)
      ac.abort()
    }
  }, [active, q])

  if (!active) return { groups: [], state: "idle" }
  if (answer.q !== q) return { groups: answer.groups, state: "looking" }
  return { groups: answer.groups, state: answer.failed ? "failed" : "done" }
}
