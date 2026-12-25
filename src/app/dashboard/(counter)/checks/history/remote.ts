"use client"

import { useEffect, useSyncExternalStore } from "react"

/**
 * What the page has already read, kept for the whole sitting: a check, a
 * month, the photo wall and the search are each asked for once and open at
 * once the second time. An older copy is shown while a newer one is fetched.
 * Keys are the route's own address, so the same thing is never held twice.
 */
type Entry = {
  data?: unknown
  /** When it was read, by this device's clock: how old it is. */
  at: number
  /** When it was read, by the server's clock: which of two copies is newer. */
  asOf: number
  failed?: boolean
}

const NONE: Entry = { at: 0, asOf: 0 }
const kept = new Map<string, Entry>()
const running = new Map<string, Promise<void>>()
const listeners = new Set<() => void>()

function put(key: string, entry: Entry) {
  kept.set(key, entry)
  for (const l of listeners) l()
}

function subscribe(l: () => void) {
  listeners.add(l)
  return () => void listeners.delete(l)
}

/** Read it now unless a copy younger than `maxAge` is here or on its way. */
export function ensure(key: string, maxAge = 5 * 60_000, extra = ""): Promise<void> {
  const has = kept.get(key)
  if (has?.data !== undefined && Date.now() - has.at < maxAge) return Promise.resolve()
  const going = running.get(key)
  if (going) return going
  if (has?.failed) put(key, { ...has, failed: false })
  const work = fetch(`/api/checks/history/${key}${extra}`)
    .then(async (r) => {
      if (!r.ok) throw new Error(String(r.status))
      const data = (await r.json()) as { asOf?: number }
      put(key, { data, at: Date.now(), asOf: data.asOf ?? 0 })
    })
    // With a copy on screen a failed refresh changes nothing; without one the page says so.
    .catch(() => put(key, { ...(kept.get(key) ?? NONE), failed: true }))
    .finally(() => running.delete(key))
  running.set(key, work)
  return work
}

/** Put in what the page itself brought, unless what is here is newer. */
export function seed(key: string, data: unknown, asOf: number) {
  if ((kept.get(key)?.asOf ?? 0) < asOf) put(key, { data, at: Math.min(Date.now(), asOf), asOf })
}

/** Change every kept copy that `change` knows; it returns the same object for the ones it does not. */
export function patchKept<T>(prefix: string, change: (data: T) => T) {
  for (const [key, e] of kept) {
    if (e.data === undefined || !key.startsWith(prefix)) continue
    const next = change(e.data as T)
    if (next !== e.data) put(key, { ...e, data: next })
  }
}

/** Forget it and read it again; what is on screen stays until the new copy lands. */
export function refresh(key: string): Promise<void> {
  const e = kept.get(key)
  if (e) kept.set(key, { ...e, at: 0 })
  return ensure(key, 0)
}

/** One kept thing, read when it is not here yet. `first` is what the page brought, for the first paint. A null key reads nothing. */
export function useRemote<T>(key: string | null, first?: T, opts: { maxAge?: number; extra?: string; /** The page brought all there is: never read. */ still?: boolean } = {}): { data: T | undefined; failed: boolean; retry: () => void } {
  const entry = useSyncExternalStore(
    subscribe,
    () => (key ? (kept.get(key) ?? NONE) : NONE),
    () => NONE,
  )
  const { maxAge, extra, still } = opts
  const brought = first !== undefined
  useEffect(() => {
    if (key && !still && !(brought && !kept.has(key))) void ensure(key, maxAge, extra)
  }, [key, maxAge, extra, still, brought])
  const data = (entry.data as T | undefined) ?? first
  return { data, failed: data === undefined && Boolean(entry.failed), retry: () => key && void ensure(key, 0, extra) }
}
