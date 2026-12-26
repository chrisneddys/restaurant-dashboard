"use client"

import { loading } from "@/lib/counter/section-data"
import { HomeClient } from "../home-client"

/** In `(home)`, not at `count/`, so it wraps this page only: the same head and the board's shape, with nothing loaded yet. */
export default function Loading() {
  return <HomeClient sections={{ week: loading() }} />
}
