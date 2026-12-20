import type { Presentation } from "@/lib/chat/present"

/**
 * THE BUSINESS BRIEF — one compact snapshot per account of what the owner
 * asks about most, built from the same functions the pages and the chat
 * tools already use, so the fast lane can answer in one model call.
 *
 * Three views of one load:
 *   - `text`   what the fast-lane model reads (plain text, ~3-5k tokens);
 *   - `facts`  the same numbers, raw, which ride on the answer as the
 *              `readBusinessBrief` tool part so `verify-numbers.ts` checks a
 *              fast answer against them exactly as it checks a tool answer;
 *   - `cards`  the three live facts for the chat start screen.
 */

/** The pictures built with the brief that a fast answer may pick with `show`. */
export const BRIEF_PICTURE_IDS = ["weeksSales", "weeksKept", "days", "stores", "topSellers"] as const
export type BriefPictureId = (typeof BRIEF_PICTURE_IDS)[number]

/** A window's P&L, in the units `buildTotals` returns (percents are FRACTIONS). */
export interface BriefWindow {
  label: string
  from: string
  to: string
  netSales: number
  kept: number
  laborDollars: number
  laborPct: number
  foodCostDollars: number
  foodCostPct: number
}

export interface BriefCard {
  id: string
  value: string
  label: string
  sub: string
  tone: "good" | "bad" | "neutral"
  question: string
}

/** Raw numbers, deliberately flat-ish: `verify-numbers` pairs siblings and same-named keys. */
export interface BriefFacts {
  businessDay: string
  stores: Array<{ id: string; name: string }>
  today: {
    /** Net sales so far today, through `throughHour` (hourly summary). */
    netSalesSoFar: number | null
    /** The same stretch of the comparison day. */
    priorSameTime: number | null
    against: string | null
    throughHour: number | null
  } | null
  windows: Record<string, BriefWindow>
  weeks: BriefWindow[]
  days: Array<{ date: string; netSales: number }>
  perStore: Array<{ storeId: string; storeName: string; windows: Record<string, BriefWindow> }>
  topSellers: Array<{ itemName: string; qty: number; revenue: number }>
  priceMovers: Array<{ name: string; unit: string; latest: number; median: number; change: number; movePct: number; at: string }>
  invoices: { inReview: number; sample: Array<{ vendor: string; number: string | null; total: number }> } | null
  inventory: Array<{ storeName: string; reorderNow: number; reorderSoon: number; urgent: string[] }> | null
  checks: Array<{ storeName: string; onTimePct: number | null; missed: number; late: number; open: number }> | null
  crew: Array<{ storeName: string; date: string; scheduledHours: number | null; shifts: number; openSlots: number }> | null
  weather: Array<{ storeName: string; date: string; label: string | null; highF: number | null; lowF: number | null; rainChancePct: number | null }> | null
  caveats: string[]
}

export interface BusinessBrief {
  version: number
  accountId: string
  /** LA business day the brief was built for, `YYYY-MM-DD`. */
  businessDay: string
  /** Newest sync stamp across the sources the brief reads, ISO; the build time when none is known. */
  asOf: string
  builtAt: string
  /** The cache key part this brief was built against (see `cache.ts`). */
  stamp: string
  text: string
  facts: BriefFacts
  pictures: Partial<Record<BriefPictureId, Presentation>>
  cards: BriefCard[]
  /** Sections that failed or timed out; the fast lane must escalate questions about them. */
  unavailable: string[]
  buildMs: number
}
