import { reasonLabel } from "@/lib/counter/waste-reasons"

/**
 * "Thrown out", added up. The one sum behind the Waste tab's headline, its
 * bars by reason, the by-store comparison and the Inventory overview's
 * "Thrown out" tile.
 *
 * An entry on an item with no price on file has `dollars: null`. It is
 * counted as an entry and listed, and never added in as $0: the total says
 * how many entries it is the value of. With no priced entry at all the total
 * is `null`, an unknown, not zero.
 *
 * Client-safe: no Prisma, only arithmetic.
 */

type WasteLine = {
  /** The stored reason id ("DROPPED", "EXPIRY"…). */
  reason: string
  /** Null when the item has no price on file. */
  dollars: number | null
}

export type WasteReasonBar = {
  id: string
  label: string
  entries: number
  /** Entries with no price: listed, not in `dollars`. */
  unpriced: number
  /** Σ of this reason's priced entries. Null when none has a price. */
  dollars: number | null
}

export type WasteSummary = {
  entries: number
  /** Entries with a price: what `dollars` is the value of. */
  valued: number
  unpriced: number
  /** Σ of the priced entries. Null when there is none: an unknown, never $0. */
  dollars: number | null
  /** One bar per reason that was logged, biggest first; a reason with no priced entry last. */
  reasons: WasteReasonBar[]
}

export function summarizeWaste(lines: ReadonlyArray<WasteLine>): WasteSummary {
  const by = new Map<string, { entries: number; unpriced: number; dollars: number }>()
  let valued = 0
  let dollars = 0
  for (const l of lines) {
    const r = by.get(l.reason) ?? { entries: 0, unpriced: 0, dollars: 0 }
    by.set(l.reason, r)
    r.entries++
    if (l.dollars === null) r.unpriced++
    else {
      r.dollars += l.dollars
      valued++
      dollars += l.dollars
    }
  }
  const reasons = [...by].map(([id, r]): WasteReasonBar => ({
    id,
    label: reasonLabel(id),
    entries: r.entries,
    unpriced: r.unpriced,
    dollars: r.unpriced < r.entries ? r.dollars : null,
  }))
  // Biggest first; a reason nobody can value yet goes last, then by name so the order is stable.
  reasons.sort((a, b) => (b.dollars ?? -1) - (a.dollars ?? -1) || a.label.localeCompare(b.label))
  return {
    entries: lines.length,
    valued,
    unpriced: lines.length - valued,
    dollars: valued > 0 ? dollars : null,
    reasons,
  }
}

/**
 * The waste log's search: an item is found by the plain name shown on its tile
 * or by the raw name off the invoice ("ground beef 73/27 halal creekstone"),
 * case ignored. An empty search finds everything.
 */
export function matchesWasteSearch(item: { name: string; rawName?: string }, search: string): boolean {
  const needle = search.trim().toLowerCase()
  if (!needle) return true
  return item.name.toLowerCase().includes(needle) || (item.rawName?.toLowerCase().includes(needle) ?? false)
}
