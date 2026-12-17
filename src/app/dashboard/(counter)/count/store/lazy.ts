"use client"

import { useState } from "react"
import { useSearchParams } from "next/navigation"

/**
 * True from the first time the tab `key` is open (`?tab=`), and from then on:
 * a tab's content is read when it is first opened, never with the page, and
 * not again when the owner switches away and back.
 */
export function useTabOpened(key: string): boolean {
  const open = useSearchParams().get("tab") === key
  const [seen, setSeen] = useState(open)
  if (open && !seen) setSeen(true)
  return seen || open
}
