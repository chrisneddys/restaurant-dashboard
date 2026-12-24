"use client"

import { loading } from "@/lib/counter/section-data"
import { HomeClient } from "../home-client"

/**
 * In the `(home)` group with the home page, not at `count/`, so it wraps the
 * home only: at `count/` it wrapped the walk, the one-item page and Sizes and
 * list as well, and put the home's whole client on their first load.
 *
 * Home with nothing loaded yet: the title and a card per store, each
 * holding the space its figures will take, then the Do first line.
 */
export default function Loading() {
  return <HomeClient sections={{ cards: loading(), supplies: loading(), week: loading() }} />
}
