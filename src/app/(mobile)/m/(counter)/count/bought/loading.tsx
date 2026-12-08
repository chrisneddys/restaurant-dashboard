"use client"

import { loading } from "@/lib/counter/section-data"
import { BoughtClient } from "@/app/dashboard/(counter)/count/bought/bought-client"

/**
 * The screen itself with nothing loaded yet: its head, its store bar and each
 * block's own outline, so the real figures land in place and nothing moves.
 */
export default function Loading() {
  return <BoughtClient sections={{ bought: loading(), missing: loading() }} />
}
