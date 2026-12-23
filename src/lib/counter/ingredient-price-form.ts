/**
 * The price box on an ingredient's page. It asks what one bottle, sleeve or
 * box costs; the stored cost stays per recipe unit, because every recipe
 * multiplies that one. `per` is recipe units in what the box asks about.
 */

/** The stored cost as a person would type it: 6.158500000000001 is 6.1585. */
export const priceAsTyped = (cost: number | null, per: number): string =>
  cost === null ? "" : String(Number((cost * per).toPrecision(12)))

/** What a typed price stores; null for an empty box, NaN when it is not a price. */
export function costFromTyped(typed: string, per: number): number | null {
  const t = typed.trim().replace(/^\$/, "").replace(/,/g, "")
  if (t === "") return null
  const price = Number(t)
  return Number.isFinite(price) && price >= 0 ? Number((price / per).toPrecision(12)) : NaN
}
