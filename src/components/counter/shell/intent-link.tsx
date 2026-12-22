"use client"

import Link from "next/link"
import { useEffect, useRef, useState, type ComponentProps } from "react"
import { warmLater } from "./warm-queue"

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
 * work to pages someone is about to open. A mouse has to rest on the link for
 * a moment (crossing a list is not intent), and a finger that starts to
 * scroll calls it off. The few links pressed most pass `warm` and are fetched
 * in a quiet moment instead (`warm-queue.ts`). Once fetched, a page is reused
 * for the client cache's lifetime (`staleTimes` in next.config.ts).
 *
 * Every in-app link uses this one, not `next/link`: a plain link is the
 * skeleton-then-page wait described above.
 */
const REST_MS = 50
const SCROLL_MS = 30

export type IntentLinkProps = ComponentProps<typeof Link> & {
  /** Fetch this page in a quiet moment, before anyone reaches for it. */
  warm?: boolean
}

export function IntentLink({ warm = false, ...props }: IntentLinkProps) {
  const [wanted, setWanted] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const want = () => setWanted(true)
  const wantAfter = (ms: number) => {
    clearTimeout(timer.current)
    timer.current = setTimeout(want, ms)
  }
  const forget = () => clearTimeout(timer.current)
  useEffect(() => () => clearTimeout(timer.current), [])
  useEffect(() => (warm ? warmLater(() => setWanted(true)) : undefined), [warm])
  const { onPointerEnter, onPointerLeave, onPointerDown, onTouchStart, onTouchMove, onFocus, ...rest } = props
  return (
    <Link
      {...rest}
      // `prefetch={false}` still means never: a link that only changes the address.
      prefetch={props.prefetch === false ? false : wanted ? true : null}
      onPointerEnter={(e) => {
        if (e.pointerType !== "touch") wantAfter(REST_MS)
        onPointerEnter?.(e)
      }}
      onPointerLeave={(e) => {
        if (e.pointerType !== "touch") forget()
        onPointerLeave?.(e)
      }}
      onPointerDown={(e) => {
        if (e.pointerType !== "touch") want()
        onPointerDown?.(e)
      }}
      onTouchStart={(e) => {
        wantAfter(SCROLL_MS)
        onTouchStart?.(e)
      }}
      onTouchMove={(e) => {
        forget()
        onTouchMove?.(e)
      }}
      onFocus={(e) => {
        want()
        onFocus?.(e)
      }}
    />
  )
}
