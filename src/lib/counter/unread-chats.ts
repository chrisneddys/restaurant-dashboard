"use client"

import { useEffect, useSyncExternalStore } from "react"

/**
 * How many crew messages this owner has not opened, in one place in the
 * browser: the sidebar, the phone's bar and More, and Overview's line. Each
 * was drawn from its own server read at its own moment and stays on screen
 * across pages, so the newest reading wins, and opening a conversation clears
 * them all at once instead of at the next page load.
 */
export type UnreadCount = { count: number; /** When it was read, epoch ms. */ at: number }

let newest: UnreadCount | null = null
const watchers = new Set<() => void>()
const subscribe = (f: () => void) => {
  watchers.add(f)
  return () => void watchers.delete(f)
}

function offer(v: UnreadCount) {
  if (newest && (v.at <= newest.at || v.count === newest.count)) {
    if (v.at > newest.at) newest = v
    return
  }
  newest = v
  for (const f of watchers) f()
}

/** What the open Store checks page has just worked out. Newer than anything a server sent before it, whatever this device's clock says. */
export function publishUnread(count: number) {
  offer({ count, at: Math.max(Date.now(), (newest?.at ?? 0) + 1) })
}

export function useUnreadChats(server: UnreadCount | undefined): number {
  const now = useSyncExternalStore(
    subscribe,
    () => newest,
    () => null,
  )
  useEffect(() => {
    if (server) offer(server)
  }, [server])
  if (!server) return now?.count ?? 0
  return now && now.at > server.at ? now.count : server.count
}
