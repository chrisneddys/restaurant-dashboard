"use client"

import { useEffect, useEffectEvent } from "react"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import type { DateRange } from "@/lib/counter/date-range"
import { writeCounterParams } from "@/lib/counter/url-state"
import { warmLater } from "./warm-queue"

type Prefetch = Parameters<ReturnType<typeof useRouter>["prefetch"]>[1]

/**
 * The ‹ › arrows' half of `IntentLink`: this page, for the day or week an
 * arrow goes to, fetched before the arrow is pressed.
 *
 * The earlier window waits in the quiet queue (stepping back a day is the
 * commonest thing done with a date); either one is fetched at once when a
 * finger or the pointer reaches its arrow. The address is the one every
 * page's own `push` writes, `writeCounterParams` over the current one, so the
 * press finds the page already there.
 */
export function useWarmRange(earlier: DateRange): (range: DateRange) => void {
  const router = useRouter()
  const pathname = usePathname()
  const search = useSearchParams()?.toString() ?? ""
  const warm = (range: DateRange) => {
    const qs = writeCounterParams(new URLSearchParams(search), { range }).toString()
    // The whole page, not only its loading state: Next's enum, by its value.
    router.prefetch?.(qs ? `${pathname}?${qs}` : (pathname ?? "/"), { kind: "full" } as unknown as Prefetch)
  }
  const warmEarlier = useEffectEvent(() => warm(earlier))
  const key = `${pathname}?${search}|${earlier.start.getTime()}`
  useEffect(() => warmLater(() => warmEarlier()), [key])
  return warm
}
