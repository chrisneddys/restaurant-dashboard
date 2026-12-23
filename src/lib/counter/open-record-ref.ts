import { deskRouteFor } from "./route-shape"

/**
 * Which record an address opens: one invoice, order, person, day. Pure, so the
 * ask bar can name it and the chat route can look it up from the same rule.
 */
export type OpenRecordRef =
  | { kind: "invoice" | "order" | "person" | "item" | "recipe" | "count" | "vendor" | "menu"; id: string }
  | { kind: "day"; id: string; day: string }
  | { kind: "check"; id: string; check: string | null; day: string | null }

const DAY = /^\d{4}-\d{2}-\d{2}$/
const ID = /^[A-Za-z0-9_-]{1,64}$/

const ROUTES: ReadonlyArray<{ under: string; kind: OpenRecordRef["kind"]; tail?: string }> = [
  { under: "/dashboard/invoices/", kind: "invoice" },
  { under: "/dashboard/orders/", kind: "order" },
  { under: "/dashboard/labor/people/", kind: "person" },
  { under: "/dashboard/ingredients/", kind: "item" },
  { under: "/dashboard/recipes/", kind: "recipe" },
  { under: "/dashboard/operations/inventory/counts/", kind: "count" },
  { under: "/dashboard/operations/vendors/", kind: "vendor" },
  { under: "/dashboard/menu/catalog/", kind: "menu" },
  { under: "/dashboard/stores/", kind: "day", tail: "/day" },
]

/** Pages that sit where a record id would. */
const LISTS = new Set(["all", "prices", "new", "reviews"])

/** Which record an address is, or null when it is a list, a summary or nothing we know. */
export function openRecordRef(at: unknown): OpenRecordRef | null {
  if (typeof at !== "string" || !at.startsWith("/") || at.length > 400) return null
  const cut = at.indexOf("?")
  const path = deskRouteFor(cut < 0 ? at : at.slice(0, cut))
  const params = new URLSearchParams(cut < 0 ? "" : at.slice(cut + 1))
  const askedDay = params.get("date") ?? params.get("day")
  const day = askedDay && DAY.test(askedDay) ? askedDay : null

  if (path === "/dashboard/checks/task") {
    const store = params.get("store") ?? ""
    return ID.test(store) ? { kind: "check", id: store, check: params.get("kind"), day } : null
  }

  for (const r of ROUTES) {
    if (!path.startsWith(r.under) || !path.endsWith(r.tail ?? "")) continue
    const raw = path.slice(r.under.length, path.length - (r.tail?.length ?? 0))
    if (!raw || raw.includes("/") || LISTS.has(raw)) return null
    let id: string
    try {
      id = decodeURIComponent(raw)
    } catch {
      return null
    }
    if (r.kind === "vendor") return id.length <= 120 ? { kind: "vendor", id } : null
    if (!ID.test(id)) return null
    if (r.kind === "check") return null
    if (r.kind === "day") return day ? { kind: "day", id, day } : null
    return { kind: r.kind, id }
  }
  return null
}

/** Part of the answer cache's key: the same words over two invoices are two questions. */
export function recordKey(r: OpenRecordRef | null): string {
  if (!r) return ""
  const parts: string[] = [r.kind, r.id]
  if (r.kind === "day" || r.kind === "check") parts.push(r.day ?? "")
  if (r.kind === "check") parts.push(r.check ?? "")
  return parts.join(":")
}

const POINTERS = new Set(
  "this that these those it its here he she him her his hers they them their".split(" "),
)
/** "This week" is a time, not the thing on screen. */
const TIMES = new Set("week weekend month year quarter morning afternoon evening time".split(" "))
const NOUNS = new Set("invoice bill order vendor item person recipe day dish check count total one".split(" "))

/** Leans on what is open ("how much was this", "who was the vendor"): needs the record, not the business brief. */
export function pointsAtRecord(question: string): boolean {
  const words = question.toLowerCase().split(/[^a-z]+/)
  return words.some((w, i) => (POINTERS.has(w) && !TIMES.has(words[i + 1] ?? "")) || (w === "the" && NOUNS.has(words[i + 1] ?? "")))
}
