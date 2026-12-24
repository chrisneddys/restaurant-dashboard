import { linksFromOutput } from "@/lib/chat/return"

/**
 * One source an answer read, and the two pure helpers that build it.
 *
 * NO `"use client"` here, on purpose: `adapters/ask.ts` (server) rebuilds a
 * stored turn's Read row from `ToolCall.args`/`result` with these, and the
 * client's `ask-state.ts` re-exports them for the Ask surfaces. A helper that
 * both halves call has to live on neither side.
 */

/**
 * One source an answer read: what it was, what it was asked, and how fresh
 * the table behind it is.
 *
 * The proposal's "Read row", and the reason it is worth more than the tool
 * name alone: a reader who cannot see the parameters cannot tell an answer
 * about the right week from an answer about the wrong one, and Otter backfills
 * closed windows, so a figure with no `asOf` cannot be checked at all.
 */
export interface ToolRead {
  tool: string
  /** `store=Hollywood · days=30`, or null when the tool took no arguments. */
  params: string | null
  /** ISO stamp from the tool's own result, or null when it reports none. */
  asOf: string | null
  /** The page that shows the same figures at the same store and dates. Desk address. */
  page?: { label: string; href: string }
}

/** The page link the server put on a look-up's result, if it has one. */
export function pageFromOutput(output: unknown): Pick<ToolRead, "page"> {
  const page = linksFromOutput(output).find((l) => l.kind === "page")
  return page ? { page: { label: page.label, href: page.href } } : {}
}

const dayWords = (iso: string): string => {
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`)
  return Number.isFinite(d.getTime()) ? d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }) : iso
}

/** The arguments an owner would recognise, in the order they read best. */
const SAID = ["item", "itemQuery", "query", "vendor", "invoiceNumber", "orderId", "ingredient", "category", "platform"]

/**
 * What the look-up was asked for, in words: "ground beef, Dec 1 to Dec 22,
 * one store". Argument names, ids and switches are left out: an owner checks
 * WHAT was read and for WHEN.
 */
export function formatToolParams(args: unknown): string | null {
  if (!args || typeof args !== "object" || Array.isArray(args)) return null
  const a = args as Record<string, unknown>
  const parts: string[] = []
  for (const k of SAID) {
    const v = a[k]
    if (typeof v === "string" && v.trim()) parts.push(v.trim().length > 40 ? `${v.trim().slice(0, 39)}…` : v.trim())
  }
  const r = a.dateRange
  if (r && typeof r === "object") {
    const { from, to } = r as { from?: unknown; to?: unknown }
    if (typeof from === "string" && typeof to === "string") {
      parts.push(from === to ? dayWords(from) : `${dayWords(from)} to ${dayWords(to)}`)
    }
  }
  if (Array.isArray(a.storeIds) && a.storeIds.length > 0) {
    parts.push(a.storeIds.length === 1 ? "one store" : `${a.storeIds.length} stores`)
  }
  return parts.length > 0 ? parts.join(", ") : null
}

/** The `asOf` a tool attached to its own result, if it reported one. */
export function asOfFromOutput(output: unknown): string | null {
  if (!output || typeof output !== "object" || Array.isArray(output)) return null
  const v = (output as Record<string, unknown>).asOf
  return typeof v === "string" ? v : null
}

