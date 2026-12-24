import { shortStoreName } from "@/lib/checks/names"
import { plainName } from "@/lib/counter/plain-names"
import type { PrismaClient } from "@/generated/prisma/client"
import { resolvePerson } from "@/lib/counter/adapters/person-read"
import { getVendorName } from "@/lib/counter/adapters/vendor"
import type { OpenRecordRef } from "@/lib/counter/open-record-ref"
import { CHECK_LABEL } from "@/lib/checks/time"
import type { ToolGroupName } from "./tool-groups"

export { openRecordRef, pointsAtRecord, recordKey, type OpenRecordRef } from "@/lib/counter/open-record-ref"

/**
 * THE RECORD ON SCREEN WHEN A QUESTION IS ASKED.
 *
 * "How much was this one?" from an open invoice used to reach the model as a
 * question about the Invoices page. The browser sends the address it is on
 * (`askScope.at`); this reads it into one line naming the record, looked up
 * inside the account. The address is untrusted: it only ever picks a row the
 * account owns, and a path that names none adds nothing to the question.
 */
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
      return r ? `the ingredient ${plain(plainName(r.name))} (canonicalIngredientId ${ref.id})` : null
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
      // The page is named by the tidy spelling; the invoices carry several.
      const v = await getVendorName(ref.id, accountId)
      return v ? `the vendor ${plain(v.name)}` : null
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
  const said = await name(ref, { ...look, stores: look.stores.map((s) => ({ ...s, name: shortStoreName(s.name) })) })
  return said
    ? `Open on the owner's screen: ${said}. "This", "it" or "here" means that record, and its own store and date win over the line above.`
    : null
}
