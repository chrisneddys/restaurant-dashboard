"use client"

import Link from "next/link"
import { useSurfaceHref } from "@/components/counter"
import type { AlertCause } from "@/lib/counter/alert-cause"

/** The button from an alert to the day, item or check it is about. Nothing when it has no page. */
export function CauseLink({ cause, className }: { cause: AlertCause | null; className: string }) {
  const surfaceHref = useSurfaceHref()
  if (!cause) return null
  return (
    <Link className={className} href={surfaceHref(cause.href)}>
      {cause.label}
    </Link>
  )
}
