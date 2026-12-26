"use client"

import { loading } from "@/lib/counter/section-data"
import { HistoryClient } from "@/app/dashboard/(counter)/count/history/history-client"

/** The same head and the board's shape, with nothing loaded yet. */
export default function Loading() {
  return <HistoryClient phone sections={{ history: loading() }} />
}
