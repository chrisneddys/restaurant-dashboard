import type { Prisma } from "@/generated/prisma/client"
import { prisma } from "@/lib/prisma"
import { vendorMatchKey } from "@/lib/vendor-normalize"

/**
 * A person's "that is not this item": an undone link, kept as an
 * `IngredientMatchDecision` marked UNDONE. The automatic runs never relink the
 * pair, and a new bill (`matchNewLineItems`) must not either: until 2026-12-24
 * it did, by the name of the product, so an Undo came back with the next bill.
 *
 * A vendor bills several codes under one name (KEVIDKO's boxes), so a refusal
 * that has a code holds for that code only.
 *
 * `codeOnly` is for a name taught by hand at one store: a refusal by name at
 * another store does not outrank it (undoing forgets that store's own name),
 * but a refused code still does.
 */
export type RefusedLine = { vendorName: string; sku: string | null; productName: string }

const clean = (s: string | null) => s?.trim() || null
const keyOf = (vendor: string, by: "sku" | "name", what: string, itemId: string) => `${vendor}\u0000${by}\u0000${what}\u0000${itemId}`

export type Refused = (line: RefusedLine, itemId: string, codeOnly?: boolean) => boolean

/** Whether a person has said this line is not that item. */
export function refusalsOf(rows: ReadonlyArray<RefusedLine & { canonicalIngredientId: string }>): Refused {
  const said = new Set(
    rows.map((r) => {
      const sku = clean(r.sku)
      return keyOf(vendorMatchKey(r.vendorName), sku ? "sku" : "name", sku ?? r.productName.trim().toLowerCase(), r.canonicalIngredientId)
    }),
  )
  return (line, itemId, codeOnly = false) => {
    const vendor = vendorMatchKey(line.vendorName)
    const sku = clean(line.sku)
    return (!codeOnly && said.has(keyOf(vendor, "name", line.productName.trim().toLowerCase(), itemId))) || (sku !== null && said.has(keyOf(vendor, "sku", sku, itemId)))
  }
}

export const REFUSED = "UNDONE"

export async function loadRefusals(accountId: string) {
  return refusalsOf(
    await prisma.ingredientMatchDecision.findMany({
      where: { accountId, status: REFUSED },
      select: { vendorName: true, sku: true, productName: true, canonicalIngredientId: true },
    }),
  )
}

/** A person linked the line to the item after all: their earlier "no" is over. */
export async function liftRefusal(tx: Pick<Prisma.TransactionClient, "ingredientMatchDecision">, accountId: string, line: RefusedLine, itemId: string): Promise<void> {
  const rows = await tx.ingredientMatchDecision.findMany({
    where: { accountId, status: REFUSED, canonicalIngredientId: itemId },
    select: { id: true, vendorName: true, sku: true, productName: true, canonicalIngredientId: true },
  })
  const ids = rows.filter((r) => refusalsOf([r])(line, itemId)).map((r) => r.id)
  if (ids.length > 0) await tx.ingredientMatchDecision.updateMany({ where: { id: { in: ids }, accountId }, data: { status: "LIFTED" } })
}
