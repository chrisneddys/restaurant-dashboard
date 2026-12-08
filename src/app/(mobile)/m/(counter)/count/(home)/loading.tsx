"use client"

import { loading } from "@/lib/counter/section-data"
import { HomeClient } from "@/app/dashboard/(counter)/count/home-client"

/**
 * In the `(home)` group, beside the home page only: see the desk's.
 *
 * Home with nothing loaded yet: the title, the store bar, three tiles with
 * empty rings and the four lines by name, each holding the space its figure
 * will take.
 */
export default function Loading() {
  return <HomeClient sections={{ week: loading(), order: loading(), bought: loading(), missing: loading(), waste: loading() }} />
}
