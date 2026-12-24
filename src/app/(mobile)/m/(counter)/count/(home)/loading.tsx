"use client"

import { loading } from "@/lib/counter/section-data"
import { HomeClient } from "@/app/dashboard/(counter)/count/home-client"

/**
 * In the `(home)` group, beside the home page only: see the desk's.
 *
 * Home with nothing loaded yet: the title and a card per store, each
 * holding the space its figures will take, then the Do first line.
 */
export default function Loading() {
  return <HomeClient sections={{ cards: loading(), supplies: loading(), week: loading() }} />
}
