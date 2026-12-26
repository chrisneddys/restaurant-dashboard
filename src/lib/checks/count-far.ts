import { shelfTotal, unconverted, valuesFit, type Layer } from "@/lib/counter/count-layers"

/** Entered, and far from the last inventory. All anyone entering is ever told: not by how much, nor what it was. */
export type Far = "less" | "more"

/**
 * Whether what was entered reads like a slip beside last time: about a third
 * of it or less, or over three times it. Off by under one or two of the
 * biggest box is only a small shelf moving. Pure.
 */
export function farFromLast(layers: Layer[], now: number[], last: number[] | null | undefined): Far | null {
  // Boxes with no size set are not in the total, so there is nothing to hold side by side.
  if (!layers.length || !valuesFit(layers, now) || !last || !valuesFit(layers, last) || unconverted(layers, now) || unconverted(layers, last)) return null
  const [n, was, box] = [shelfTotal(layers, now), shelfTotal(layers, last), layers[0].per]
  // None at all is an answer somebody tapped, not a slip.
  if (n <= 0 || was <= 0) return null
  if (n < was * 0.35 && was - n >= box) return "less"
  return n > was * 3 + box * 2 ? "more" : null
}
