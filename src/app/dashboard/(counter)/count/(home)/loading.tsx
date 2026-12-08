"use client"

import { loading } from "@/lib/counter/section-data"
import { HomeClient } from "../home-client"

/**
 * In the `(home)` group with the home page, not at `count/`, so it wraps the
 * home only: at `count/` it wrapped the walk, the one-item page and Sizes and
 * list as well, and put the home's whole client on their first load.
 *
 * Home with nothing loaded yet: the title, the store bar, three tiles with
 * empty rings and the four lines by name, each holding the space its figure
 * will take.
 */
export default function Loading() {
  return <HomeClient sections={{ week: loading(), order: loading(), bought: loading(), missing: loading(), waste: loading() }} />
}
