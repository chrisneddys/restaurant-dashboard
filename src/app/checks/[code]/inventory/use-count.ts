"use client"

import { useEffect, useState } from "react"
import type { Far } from "@/lib/checks/count-far"
import type { CrewCountItem, CrewCountView } from "@/lib/checks/count-view"
import { CountSync, type CrewCountApi } from "./count-sync"
import type { CrewText } from "./words"

/** What the inventory does behind its screens: sending, pictures, and going by itself. */

/** Everything done and nobody touching it for this long: it goes by itself. Every store once stopped with only Send left to tap (2026-12-06). */
const SEND_ALONE_MS = 60_000

const pictures = new Map<string, HTMLImageElement>()
/** Fetched and held, so the next item's picture is there with it, signal or not. */
function preload(src: string | null | undefined) {
  if (!src || pictures.has(src) || typeof Image === "undefined") return
  const img = new Image()
  img.src = src
  pictures.set(src, img)
}

function phoneStore(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage
  } catch {
    return null
  }
}

/** The worker that sends, for as long as the screens are up, with what it has to say. */
export function useCount({ code, initial, api, x, onSignedOut }: { code: string; initial: CrewCountView; api: CrewCountApi; x: CrewText; onSignedOut: () => void }) {
  const [toast, setToast] = useState<{ text: string; n: number } | null>(null)
  const say = (text: string) => setToast((was) => ({ text, n: (was?.n ?? 0) + 1 }))
  useEffect(() => {
    if (!toast) return
    const id = window.setTimeout(() => setToast(null), 2600)
    return () => window.clearTimeout(id)
  }, [toast])

  // The worker lives as long as this screen; what it says goes through the newest words and handlers.
  const [sync] = useState(() => new CountSync(code, initial, api, phoneStore()))
  const [far, setFar] = useState<Record<string, Far>>({})
  useEffect(() =>
    sync.listen({
      onBack: (n, all) => say(all ? x.backSent : x.backItems(n)),
      onSignedOut,
      onFirst: (item, values, countId) => {
        const ask = values.some(Boolean) ? api.far?.(countId, item, values) : null
        ask?.then((f) => f && setFar((was) => ({ ...was, [item]: f })), () => {})
      },
    }),
  )
  useEffect(() => {
    const on = () => sync.signal(true)
    const off = () => sync.signal(false)
    const seen = () => document.visibilityState === "visible" && sync.refresh()
    window.addEventListener("online", on)
    window.addEventListener("offline", off)
    document.addEventListener("visibilitychange", seen)
    sync.start()
    return () => {
      sync.stop()
      window.removeEventListener("online", on)
      window.removeEventListener("offline", off)
      document.removeEventListener("visibilitychange", seen)
    }
  }, [sync])
  return { sync, toast, say, far, setFar }
}

/** The next picture now, and every one once the first screen is up: the walk-in has no signal. */
export function usePictures(items: CrewCountItem[], next: CrewCountItem[] | undefined) {
  useEffect(() => next?.forEach((i) => preload(i.photo)), [next])
  useEffect(() => {
    const id = window.setTimeout(() => items.forEach((i) => preload(i.photo)), 1200)
    return () => window.clearTimeout(id)
  }, [items])
}

/**
 * Every item done and the last look open: what is left is one tap, and a
 * phone put down there must not lose the week. Nobody touching it for a
 * minute, looking at it or not, sends it, once the server has been read again
 * (`CountSync.sendAlone`). Closing the page sends it then: nothing on the
 * server would later. Only looking away sends nothing.
 */
export function useSendAlone(sync: CountSync, ready: boolean) {
  useEffect(() => {
    if (!ready) return
    let timer = 0
    let touch = 0
    const arm = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        const at = touch
        sync.sendAlone(() => at === touch, SEND_ALONE_MS)
        // Not sent this time (no signal, someone still changing it): asked again in a minute.
        arm()
      }, SEND_ALONE_MS)
    }
    const again = () => {
      touch += 1
      arm()
    }
    const bye = () => sync.sendLeaving()
    arm()
    const touches = ["pointerdown", "keydown", "wheel"] as const
    for (const e of touches) window.addEventListener(e, again, { passive: true })
    document.addEventListener("visibilitychange", again)
    window.addEventListener("pagehide", bye)
    return () => {
      touch = -1
      window.clearTimeout(timer)
      for (const e of touches) window.removeEventListener(e, again)
      document.removeEventListener("visibilitychange", again)
      window.removeEventListener("pagehide", bye)
    }
  }, [ready, sync])
}
