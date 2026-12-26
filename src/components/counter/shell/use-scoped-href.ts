"use client"

import { useSearchParams } from "next/navigation"
import { useSurfaceHref } from "@/components/counter/shell/use-surface"
import { carryScope } from "@/lib/counter/carry-scope"

/**
 * `useSurfaceHref`, with the store and dates on screen carried along
 * (`carryScope`). For a button on a page about a period: what it opens should
 * be about the same store and the same days. A link that names its own keeps
 * them.
 */
export function useScopedHref(): (deskPath: string) => string {
  const surface = useSurfaceHref()
  const params = useSearchParams()?.toString() ?? ""
  return (deskPath) => surface(carryScope(deskPath, new URLSearchParams(params)))
}
