import type { ReviewReason } from "@/lib/invoice-sanity"

/**
 * Copies of one bill that name each other (#555). A corrected copy names the
 * bill it corrects, and a bill set aside for another names the one that
 * replaced it. Two corrections of one bill both name the first, so the group
 * is everything reachable, not just a pair. At most one of a group counts.
 */

type Named = { kind: string; otherBillId?: string; settled?: boolean }

/** A reason that says "another copy of this bill is here", still unanswered. */
export const asksWhichCopy = (r: Named): boolean =>
  (r.kind === "corrected_bill" || r.kind === "replaced_bill") && !!r.otherBillId && !r.settled

export function storedReasons(json: unknown): ReviewReason[] {
  return Array.isArray(json) ? json.filter((r): r is ReviewReason => typeof r === "object" && r !== null && "kind" in r) : []
}

/** The other copies of `id` among `rows`, whichever side holds the link. */
export function copiesOf<T extends { id: string; reasons: readonly Named[] }>(id: string, rows: readonly T[]): T[] {
  const names = (r: T) => r.reasons.flatMap((x) => (x.otherBillId ? [x.otherBillId] : []))
  const group = new Set([id])
  for (let grew = true; grew; ) {
    grew = false
    for (const r of rows) {
      const linked = names(r)
      if (group.has(r.id)) {
        for (const n of linked) if (!group.has(n)) { group.add(n); grew = true }
      } else if (linked.some((n) => group.has(n))) {
        group.add(r.id)
        grew = true
      }
    }
  }
  return rows.filter((r) => r.id !== id && group.has(r.id))
}
