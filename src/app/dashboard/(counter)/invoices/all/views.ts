import type { InvoiceListRow } from "@/lib/counter/adapters/invoices"

/**
 * The list's views. The four in `GROUPS` are the buttons over the list; every
 * view, those four included, is in the "Show" menu beside them, so a link from
 * another page (`?view=gaps`) still lands on exactly what it named. Shared by
 * the page (which reads `?view=`) and the client.
 *
 * The three worklist views — Needs you, Doesn't add up, Needs a look, count
 * every date, the way the Needs you queue and the tiles do: a
 * figure that names a problem has to reach every invoice it counts. Every
 * other view is the trailing window the list is captioned with.
 */
export const VIEWS = ["all", "needs", "checked", "aside", "gaps", "review", "rejected", "credits"] as const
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
  aside: "Credits and set aside",
  gaps: "Doesn't add up",
  review: "Needs a look",
  rejected: "Set aside",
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
    case "rejected":
      return r.status === "REJECTED"
    case "credits":
      return r.isReturn
    default:
      return false
  }
}
