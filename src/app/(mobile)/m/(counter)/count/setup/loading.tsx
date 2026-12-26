"use client"

import { loading } from "@/lib/counter/section-data"
import { SetupClient } from "@/app/dashboard/(counter)/count/setup/setup-client"

/** The page with nothing loaded yet: the same head, and the list holding its space. */
export default function Loading() {
  return <SetupClient phone sections={{ setup: loading() }} />
}
