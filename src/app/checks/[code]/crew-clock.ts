import { useSyncExternalStore } from "react"

/**
 * The server's clock on this phone. Window times are server times, and a
 * phone's own clock can be hours off.
 *
 * Each reader asks for one plain value ("8 hr 17 min left", or whether Submit
 * is open yet) and draws again only when that value changes, so the clock
 * ticking never redraws the list.
 */
export type CrewClock = { start: number; now: () => number }

const TICK_MS = 15_000

export function makeClock(serverNow: number): CrewClock {
  const offset = serverNow - Date.now()
  return { start: serverNow, now: () => Date.now() + offset }
}

function subscribe(changed: () => void) {
  const id = window.setInterval(changed, TICK_MS)
  return () => window.clearInterval(id)
}

export function useClock<V extends string | number | boolean>(clock: CrewClock, read: (now: number) => V): V {
  return useSyncExternalStore(
    subscribe,
    () => read(clock.now()),
    () => read(clock.start),
  )
}
