"use client"

import { loading } from "@/lib/counter/section-data"
import { HomeClient } from "@/app/dashboard/(counter)/count/home-client"

/** In `(home)`, not at `count/`, so it wraps this page only: the same head and the board's shape, with nothing loaded yet. */
export default function Loading() {
  return <HomeClient phone sections={{ week: loading() }} />
}
