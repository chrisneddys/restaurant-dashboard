"use client"

import Link from "next/link"
import { useState, type ComponentProps } from "react"

/**
 * A `<Link>` that fetches its whole page the moment a finger lands on it or
 * a pointer rests on it, so the page is usually there by the time the tap or
 * click completes.
 *
 * Next's default prefetch for a dynamic page stops at its `loading.tsx`, so
 * a tab switch showed the skeleton, asked the server, and then React held the
 * figures back until 300 ms after the skeleton painted (its fallback throttle):
 * every first switch to a phone tab took ~320 ms on a local build even though
 * the page itself was ready in ~20 ms (measured 2026-12-19). A page that is
 * already fetched opens without a skeleton at all.
 *
 * Fetching on intent, not when the link scrolls into view, keeps the server
 * work to pages someone is about to open: the bottom tabs and the rail are on
 * every screen, and fetching all of them on every view would render four or
 * more extra pages per visit. Once fetched, a page is reused for the client
 * cache's lifetime (`staleTimes` in next.config.ts).
 */
export function IntentLink(props: ComponentProps<typeof Link>) {
  const [wanted, setWanted] = useState(false)
  const want = () => setWanted(true)
  const { onPointerEnter, onTouchStart, onFocus, ...rest } = props
  return (
    <Link
      {...rest}
      prefetch={wanted ? true : null}
      onPointerEnter={(e) => {
        want()
        onPointerEnter?.(e)
      }}
      onTouchStart={(e) => {
        want()
        onTouchStart?.(e)
      }}
      onFocus={(e) => {
        want()
        onFocus?.(e)
      }}
    />
  )
}
