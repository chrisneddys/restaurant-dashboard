/**
 * The codes a vendor prints on a bill (CS, EA, PK) as words. The one place
 * they are turned into words; pages and loaders all call it.
 */

/** Invoice unit codes as words: one, several, and "a case" after a price. */
const UNIT_WORDS: Record<string, [one: string, many: string]> = {
  cs: ["case", "cases"],
  case: ["case", "cases"],
  bx: ["box", "boxes"],
  bg: ["bag", "bags"],
  pk: ["pack", "packs"],
  pkg: ["pack", "packs"],
  scs: ["case", "cases"],
  tub: ["tub", "tubs"],
  bkt: ["bucket", "buckets"],
  jar: ["jar", "jars"],
  btl: ["bottle", "bottles"],
  ct: ["count", "count"],
  lb: ["lb", "lb"],
  oz: ["oz", "oz"],
  gal: ["gallon", "gallons"],
}

/** "144 cs" as "144 cases", "$3.10 / lb" as "$3.10 a pound", "6 ea" as "6". A unit not listed stays as printed. */
export function plainUnits(text: string): string {
  const m = /^(.*\d)\s*(\/)?\s*([a-z]+)$/i.exec(text)
  if (!m) return text
  const [, figure, per, code] = m
  const unit = code.toLowerCase()
  if (unit === "ea" || unit === "each") return per ? `${figure} each` : figure
  const words = UNIT_WORDS[unit]
  if (!words) return text
  return per ? `${figure} a ${words[0]}` : `${figure} ${figure.trim() === "1" ? words[0] : words[1]}`
}

/** "CS" as "case", "LB" as "lb", "EA" as "each": the code alone. */
export function unitWord(code: string | null | undefined): string {
  const unit = (code ?? "").trim().toLowerCase()
  if (unit === "ea" || unit === "each") return "each"
  return UNIT_WORDS[unit]?.[0] ?? unit
}
