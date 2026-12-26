/**
 * What crew said a store is out of, low on or can't find, as an `Alert` row
 * (owner's ask, 2026-12-24). One open alert per store and thing.
 *
 * The rows are `source: STORE_CHECK, target: INGREDIENT`, a pair nothing else
 * writes, so `isSupplyAlert` is how every page tells them from other alerts.
 * Client-safe: words and types only.
 */

export type SupplyLevel = "out" | "low" | "missing"

export const isSupplyAlert = (a: { source?: string; target: string }): boolean =>
  a.source === "STORE_CHECK" && a.target === "INGREDIENT"

/** The page where a supply is dealt with: To order's Crew asked tab, for every store. */
export const SUPPLIES_HREF = "/dashboard/count/order?tab=ask"
/** The same, at one store. */
export const suppliesHref = (storeId: string | null | undefined): string => (storeId ? `${SUPPLIES_HREF}&${new URLSearchParams({ store: storeId })}` : SUPPLIES_HREF)

const LEVEL_WORDS: Record<SupplyLevel, string> = { out: "out", low: "running low", missing: "missing" }

export const levelWords = (level: SupplyLevel): string => LEVEL_WORDS[level]

/** Out and missing stop someone working now; low is a warning. */
export const levelSeverity = (level: SupplyLevel) => (level === "low" ? ("WATCH" as const) : ("CRITICAL" as const))

/** "Lettuce: out at Van Nuys". The item leads, so no verb has to agree with "gloves" or "lettuce". */
export const supplyTitle = (name: string, level: SupplyLevel, store: string): string =>
  `${name}: ${LEVEL_WORDS[level]} at ${store}`

/** Overview's line: "Crew say 2 things are out, missing or running low". */
export const supplyCountSay = (n: number): string =>
  n === 1 ? "Crew say something is out, missing or running low" : `Crew say ${n} things are out, missing or running low`

/**
 * The name a thing off the inventory list is shown by and matched on. Not
 * `plainName`: its rules read invoice lines, and would call a tomato slicer
 * "Tomatoes".
 */
export const otherName = (raw: string): string => {
  const t = raw.replace(/\s+/g, " ").trim().slice(0, 40)
  return t ? t[0].toUpperCase() + t.slice(1) : t
}

export const otherKey = (name: string): string =>
  name.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")

/** What the alert's `metadata` holds. */
export type SupplyMeta = {
  kind: "crew-supply"
  name: string
  level: SupplyLevel
  by: string
  quote: string
  /** When the last crew message about it was written, ISO. */
  at: string
  /** Messages already read into this alert, so one is never counted twice. Newest last. */
  sources: string[]
}

export function readSupplyMeta(raw: unknown): SupplyMeta | null {
  const m = raw as Partial<SupplyMeta> | null
  if (!m || m.kind !== "crew-supply" || typeof m.name !== "string" || !m.level || !(m.level in LEVEL_WORDS)) return null
  return {
    kind: "crew-supply",
    name: m.name,
    level: m.level,
    by: typeof m.by === "string" ? m.by : "",
    quote: typeof m.quote === "string" ? m.quote : "",
    at: typeof m.at === "string" ? m.at : "",
    sources: Array.isArray(m.sources) ? m.sources.filter((s): s is string => typeof s === "string") : [],
  }
}

/** One row of "Crew say you need". */
export type SupplyRow = {
  alertId: string
  storeId: string
  store: string
  /** The inventory item, or null for something that is not on the list (soap, a mop). */
  ingredientId: string | null
  name: string
  /** The invoice name its picture is filed under. */
  rawName: string
  hasPhoto: boolean
  level: SupplyLevel
  by: string
  quote: string
  /** "Thu Dec 24, 3:12 pm". */
  when: string
}
