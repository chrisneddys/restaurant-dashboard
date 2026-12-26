import { PLACES } from "@/lib/inventory/places"

export const placeLabel = (id: string) => PLACES.find((p) => p.id === id)?.label ?? id

/** What went wrong, in words, for the line at the foot of the screen. */
export const failWords = (error: string) => (error === "network" ? "That didn't save. Try again." : error)
