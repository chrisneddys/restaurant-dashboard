"use client"

import { loading } from "@/lib/counter/section-data"
import { WasteClient } from "@/app/dashboard/(counter)/count/waste/waste-client"

/**
 * The screen itself with nothing loaded yet: its head, its store bar and each
 * block's own outline, so the real figures land in place and nothing moves.
 */
export default function Loading() {
  return <WasteClient sections={{ waste: loading() }} />
}
