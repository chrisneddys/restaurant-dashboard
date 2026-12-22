import type { StatusTone } from "@/components/counter/ui"
import type { InvoiceListRow } from "@/lib/counter/adapters/invoices"

/**
 * The list's views. The four in `GROUPS` are the buttons over the list; every
 * view, those four included, is in the "Show" menu beside them, so a link from
 * another page (`?view=gaps`) still lands on exactly what it named. Shared by
 * the page (which reads `?view=`) and the client.
 *
 * The three worklist views — Needs you, Does not add up, In review — count
 * every date, the way the Needs you queue and the "In review" tile do: a
 * figure that names a problem has to reach every invoice it counts. Every
 * other view is the trailing window the list is captioned with.
 */
export const VIEWS = ["all", "needs", "checked", "aside", "gaps", "review", "approved", "matched", "rejected", "credits"] as const
export type View = (typeof VIEWS)[number]

/** The buttons over the list, at most four. */
export const GROUPS = ["all", "needs", "checked", "aside"] as const satisfies readonly View[]

export function isView(v: string | null): v is View {
  return v !== null && (VIEWS as readonly string[]).includes(v)
}

export const VIEW_LABEL: Record<View, string> = {
  all: "All",
  needs: "Needs you",
  checked: "Checked",
  aside: "Credits and rejected",
  gaps: "Does not add up",
  review: "In review",
  approved: "Approved",
  matched: "Matched",
  rejected: "Rejected",
  credits: "Credits",
}

export function inView(r: InvoiceListRow, v: View): boolean {
  if (v === "gaps") return r.openGap
  if (v === "needs") return r.needsYou
  if (v === "review") return r.status === "REVIEW"
  if (!r.inWindow) return false
  switch (v) {
    case "all":
      return true
    case "checked":
      // The bills that are settled: a credit or anything waiting on the owner is in another group.
      return (r.status === "APPROVED" || r.status === "MATCHED") && !r.needsYou && !r.isReturn
    case "aside":
      return r.isReturn || r.status === "REJECTED"
    case "approved":
      return r.status === "APPROVED"
    case "matched":
      return r.status === "MATCHED"
    case "rejected":
      return r.status === "REJECTED"
    case "credits":
      return r.isReturn
    default:
      return false
  }
}

/** Where an invoice stands, in one plain word. */
export function standing(r: InvoiceListRow): { tone: StatusTone; word: string } {
  if (r.status === "REJECTED") return { tone: "off", word: "Rejected" }
  if (r.gap) return { tone: "bad", word: r.gap }
  if (r.status === "REVIEW") return { tone: "warn", word: "In review" }
  if (r.isReturn) return { tone: "off", word: "Credit" }
  return { tone: "good", word: r.status === "APPROVED" ? "Approved" : "Checked" }
}
