"use client"

import { useCallback, useState, useSyncExternalStore } from "react"
import { useSearchParams } from "next/navigation"

/**
 * What a page is showing (the picked week, store, item, tab), in state so a
 * tap shows at once and in the URL so a reload, Back and a sent link land in
 * the same place. No server trip: `history.replaceState`, which the router
 * follows. `push` adds a history entry, so the phone's Back closes a card.
 */
export function useInvView<K extends string>(keys: readonly K[]): { view: Record<K, string | null>; go: (patch: Partial<Record<K, string | null>>, push?: boolean) => void; back: (patch: Partial<Record<K, string | null>>) => void } {
  const params = useSearchParams()
  const read = (p: { get(k: string): string | null }) => Object.fromEntries(keys.map((k) => [k, p.get(k)])) as Record<K, string | null>
  const [view, setView] = useState(() => read(params))
  // Back, Forward or a link changed the address. Read from the window: the
  // router's copy can be one quick tap behind it.
  const [at, setAt] = useState(params)
  if (at !== params) {
    setAt(params)
    const now = typeof window === "undefined" ? view : read(new URLSearchParams(window.location.search))
    if (JSON.stringify(now) !== JSON.stringify(view)) setView(now)
  }
  const go = useCallback((patch: Partial<Record<K, string | null>>, push = false) => {
    setView((v) => ({ ...v, ...patch }))
    const url = new URL(window.location.href)
    for (const [k, v] of Object.entries(patch) as Array<[string, string | null | undefined]>) {
      if (v) url.searchParams.set(k, v)
      else url.searchParams.delete(k)
    }
    const to = url.pathname + url.search + url.hash
    if (push) window.history.pushState({ invOpen: true }, "", to)
    // Never the router's own state object: it takes that for its own write, misses the
    // new address, and puts the old one back at the next save.
    else window.history.replaceState((window.history.state as { invOpen?: boolean } | null)?.invOpen ? { invOpen: true } : {}, "", to)
  }, [])
  /** Closes a card opened with `push`; opened from a link there is no page behind it, so `patch` puts it there. */
  const back = useCallback((patch: Partial<Record<K, string | null>>) => {
    if ((window.history.state as { invOpen?: boolean } | null)?.invOpen) window.history.back()
    else go(patch)
  }, [go])
  return { view, go, back }
}

/** One thing at a time: the phone's page, or a desk window as narrow as a phone. */
const NARROW = "(max-width: 760px)"
export function useSingle(phone: boolean): boolean {
  const narrow = useSyncExternalStore(
    (f) => {
      const q = window.matchMedia(NARROW)
      q.addEventListener("change", f)
      return () => q.removeEventListener("change", f)
    },
    () => window.matchMedia(NARROW).matches,
    () => false,
  )
  return phone || narrow
}

/** Plays a small move on `el` with the shared rise time, which reduced motion sets to 0. */
export function slideIn(el: HTMLElement | null, x: number, y: number) {
  if (!el || typeof el.animate !== "function") return
  const css = getComputedStyle(el)
  const ms = parseFloat(css.getPropertyValue("--ct-dur-rise"))
  if (!ms) return
  el.animate([{ opacity: 0, transform: `translate(${x}px, ${y}px)` }, { opacity: 1, transform: "none" }], { duration: ms, easing: css.getPropertyValue("--ct-ease").trim() || "ease-out" })
}
