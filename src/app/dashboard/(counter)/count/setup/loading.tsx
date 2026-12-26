"use client"

import { loading } from "@/lib/counter/section-data"
import { SetupClient } from "./setup-client"

/** The page with nothing loaded yet: the same head, and the list and card holding their space. */
export default function Loading() {
  return <SetupClient sections={{ setup: loading() }} />
}
