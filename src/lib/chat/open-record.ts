import type { PrismaClient } from "@/generated/prisma/client"
import { deskRouteFor } from "@/lib/counter/route-shape"
import { resolvePerson } from "@/lib/counter/adapters/person-read"
import { CHECK_LABEL } from "@/lib/checks/time"
import type { ToolGroupName } from "./tool-groups"

/**
 * THE RECORD ON SCREEN WHEN A QUESTION IS ASKED.
 *
 * "How much was this one?" from an open invoice used to reach the model as a
 * question about the Invoices page. The browser sends the address it is on
 * (`askScope.at`); this reads it into one line naming the record, looked up
 * inside the account. The address is untrusted: it only ever picks a row the
 * account owns, and a path that names none adds nothing to the question.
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

/** The look-ups a question about this record needs, whatever else the question names. */
export const RECORD_GROUPS: Record<OpenRecordRef["kind"], readonly ToolGroupName[]> = {
  invoice: ["invoices"],
  order: ["orders"],
  person: ["labor"],
  item: ["costs", "invoices"],
  recipe: ["recipes"],
  count: ["inventory"],
  vendor: ["vendors", "invoices"],
  menu: ["menu"],
  day: ["sales", "labor", "orders"],
  check: ["checks"],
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

const iso = (d: Date | null) => d?.toISOString().slice(0, 10) ?? "no date"
/** Text off a row, safe to put on one line of a prompt. */
const plain = (s: string) => s.replace(/\s+/g, " ").replaceAll('"', "'").trim().slice(0, 120)

interface Look {
  accountId: string
  prisma: PrismaClient
  stores: ReadonlyArray<{ id: string; name: string }>
}

async function name(ref: OpenRecordRef, { accountId, prisma, stores }: Look): Promise<string | null> {
  const store = (id: string | null) => stores.find((s) => s.id === id)
  switch (ref.kind) {
    case "invoice": {
      const r = await prisma.invoice.findFirst({
        where: { id: ref.id, accountId },
        select: { vendorName: true, invoiceNumber: true, invoiceDate: true, totalAmount: true, storeId: true },
      })
      if (!r) return null
      const at = store(r.storeId)?.name ?? "no store set"
      return `invoice ${plain(r.invoiceNumber)} from ${plain(r.vendorName)}, dated ${iso(r.invoiceDate)}, total $${r.totalAmount.toFixed(2)}, ${at} (getInvoiceById id ${ref.id})`
    }
    case "order": {
      const r = await prisma.otterOrder.findFirst({
        where: { id: ref.id, store: { accountId } },
        select: { externalDisplayId: true, platform: true, referenceTimeLocal: true, total: true, storeId: true },
      })
      if (!r) return null
      const at = store(r.storeId)?.name ?? "one store"
      return `order ${plain(r.externalDisplayId ?? "with no number")} on ${plain(r.platform)}, ${iso(r.referenceTimeLocal)}, total $${r.total.toFixed(2)}, ${at} (getOrderById orderId ${ref.id})`
    }
    case "person": {
      const p = await resolvePerson(accountId, ref.id)
      if (!p) return null
      // First name and last initial, as every look-up gives the model.
      const last = p.name.split(" ").slice(1).at(-1)
      const said = plain(last ? `${p.first} ${last[0]}` : p.first)
      return `the page of ${said}, who works at the stores (getPerson name ${said})`
    }
    case "item": {
      const r = await prisma.canonicalIngredient.findFirst({ where: { id: ref.id, accountId }, select: { name: true } })
      return r ? `the ingredient ${plain(r.name)} (canonicalIngredientId ${ref.id})` : null
    }
    case "recipe": {
      const r = await prisma.recipe.findFirst({ where: { id: ref.id, accountId }, select: { itemName: true } })
      return r ? `the recipe ${plain(r.itemName)} (getRecipeById id ${ref.id})` : null
    }
    case "count": {
      const r = await prisma.stockCount.findFirst({
        where: { id: ref.id, store: { accountId } },
        select: { countedAt: true, storeId: true },
      })
      return r ? `the inventory counted ${iso(r.countedAt)} at ${store(r.storeId)?.name ?? "one store"}` : null
    }
    case "vendor": {
      const r = await prisma.invoice.findFirst({ where: { accountId, vendorName: ref.id }, select: { vendorName: true } })
      return r ? `the vendor ${plain(r.vendorName)}` : null
    }
    case "menu":
      return `the menu item ${ref.id.replaceAll("-", " ")}`
    case "day": {
      const s = store(ref.id)
      return s ? `one day at one store: ${s.name}, ${ref.day} (storeId ${s.id})` : null
    }
    case "check": {
      const s = store(ref.id)
      if (!s) return null
      const kind = Object.entries(CHECK_LABEL).find(([k]) => k === ref.check)?.[1].en
      return `one task on the ${kind ? `${kind} ` : ""}store check at ${s.name}${ref.day ? `, ${ref.day}` : ""} (storeId ${s.id})`
    }
  }
}

/** One line naming the open record for the model, or null when the account has no such record. */
export async function describeOpenRecord(ref: OpenRecordRef, look: Look): Promise<string | null> {
  const said = await name(ref, look)
  return said
    ? `Open on the owner's screen: ${said}. "This", "it" or "here" means that record, and its own store and date win over the line above.`
    : null
}
