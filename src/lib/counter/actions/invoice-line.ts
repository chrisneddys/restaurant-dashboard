"use server"

import { revalidatePath } from "next/cache"
import { confirmSkuMatch } from "@/app/actions/ingredient-match-actions"
import { hasOwnerAccess } from "@/lib/auth"
import { getSession } from "@/lib/auth-scope"
import { bustTags } from "@/lib/cache/cached"
import { plainName } from "@/lib/counter/plain-names"
import { recomputeCanonicalCost } from "@/lib/ingredient-cost"
import { buildGroupKey } from "@/lib/ingredient-auto-match-core"
import { REFUSED } from "@/lib/ingredient-refusals"
import { prisma } from "@/lib/prisma"
import { normalizeVendorName, vendorMatchKey } from "@/lib/vendor-normalize"

type Failed = { ok: false; error: string }
const SIGNED_OUT: Failed = { ok: false, error: "Sign in again to change this." }

async function owner(): Promise<string | null> {
  const session = await getSession()
  return session?.user && hasOwnerAccess(session.user.role) ? session.user.accountId : null
}

/** Every ingredient a line can be linked to, read when the picker opens. */
export async function openIngredientPicker(): Promise<{ ok: true; items: Array<{ id: string; name: string }> } | Failed> {
  const accountId = await owner()
  if (!accountId) return SIGNED_OUT
  const rows = await prisma.canonicalIngredient.findMany({ where: { accountId }, select: { id: true, name: true } })
  return { ok: true, items: rows.map((r) => ({ id: r.id, name: plainName(r.name) })).sort((a, b) => a.name.localeCompare(b.name)) }
}

/**
 * The old item's cost once the line is gone. If that line was its only bill,
 * the price on file came from another product: it is cleared, so recipes say
 * the cost is missing and not a wrong one. A typed or locked price stays.
 */
async function recost(accountId: string, itemId: string): Promise<void> {
  const r = await recomputeCanonicalCost(itemId)
  if (r.status !== "unchanged" || r.reason !== "no-match") return
  if (await prisma.invoiceLineItem.findFirst({ where: { canonicalIngredientId: itemId, invoice: { accountId } }, select: { id: true } })) return
  await prisma.canonicalIngredient.updateMany({
    where: { id: itemId, accountId, costLocked: false, costSource: "invoice" },
    data: { costPerRecipeUnit: null, costUpdatedAt: new Date() },
  })
}

/**
 * "Wrong ingredient? Change it" on an invoice line.
 *
 * The same product goes together: every line of this account with the vendor
 * and item number (or, with no number, the same name at the same store) that
 * is linked to the wrong item. They are unlinked, what was learned is
 * forgotten and the pair is kept as a standing "no" (`ingredient-refusals`),
 * then the right item is taught through `confirmSkuMatch`, the one place a
 * link is learned. `itemId` null only takes the link off.
 */
export async function changeLineIngredient(input: { lineId: string; itemId: string | null }): Promise<{ ok: true; lines: number } | Failed> {
  const accountId = await owner()
  if (!accountId) return SIGNED_OUT
  if (typeof input.lineId !== "string" || (input.itemId !== null && typeof input.itemId !== "string")) return { ok: false, error: "Pick an ingredient." }

  const [line, target] = await Promise.all([
    prisma.invoiceLineItem.findFirst({
      where: { id: input.lineId, invoice: { accountId } },
      select: { id: true, sku: true, productName: true, canonicalIngredientId: true, invoice: { select: { vendorName: true, storeId: true } } },
    }),
    input.itemId === null ? null : prisma.canonicalIngredient.findFirst({ where: { id: input.itemId, accountId }, select: { id: true } }),
  ])
  if (!line) return { ok: false, error: "That line is not on this account." }
  if (input.itemId !== null && !target) return { ok: false, error: "That ingredient is not on this account." }
  // A line with no item number is remembered by its store.
  if (target && !line.sku && !line.invoice.storeId) return { ok: false, error: "Pick this invoice's store first." }
  const was = line.canonicalIngredientId
  if (was === input.itemId) return { ok: true, lines: 0 }

  let lines = 0
  if (was !== null) {
    const vendorKey = vendorMatchKey(line.invoice.vendorName)
    const linked = await prisma.invoiceLineItem.findMany({
      where: line.sku
        ? { sku: line.sku, canonicalIngredientId: was, invoice: { accountId } }
        : { sku: null, productName: { equals: line.productName, mode: "insensitive" as const }, canonicalIngredientId: was, invoice: { accountId, storeId: line.invoice.storeId } },
      select: { id: true, productName: true, invoice: { select: { vendorName: true } } },
    })
    const same = linked.filter((l) => vendorMatchKey(l.invoice.vendorName) === vendorKey)
    const vendorName = normalizeVendorName(line.invoice.vendorName)
    const names = [...new Map([line, ...same].map((l) => [l.productName.trim().toLowerCase(), l.productName])).values()]
    const groupKeys = names.map((n) => buildGroupKey(vendorName, n))
    await prisma.$transaction(async (tx) => {
      const res = await tx.invoiceLineItem.updateMany({
        where: { id: { in: [...new Set([line.id, ...same.map((l) => l.id)])] }, canonicalIngredientId: was, invoice: { accountId } },
        data: { canonicalIngredientId: null, matchSource: null, matchedAt: null },
      })
      lines = res.count
      if (line.sku) {
        await tx.ingredientSkuMatch.deleteMany({ where: { accountId, vendorKey, sku: line.sku, canonicalIngredientId: was } })
      } else if (line.invoice.storeId) {
        await tx.ingredientAlias.deleteMany({
          where: { rawName: { in: names, mode: "insensitive" }, canonicalIngredientId: was, storeId: line.invoice.storeId, store: { accountId } },
        })
      }
      // The automatic link being corrected, if there was one, is undone with it.
      await tx.ingredientMatchDecision.updateMany({
        where: { accountId, status: "APPLIED", groupKey: { in: groupKeys }, sku: line.sku, canonicalIngredientId: was },
        data: { status: REFUSED, undoneAt: new Date() },
      })
      await tx.ingredientMatchDecision.createMany({
        data: names.map((productName, i) => ({
          accountId,
          groupKey: groupKeys[i]!,
          vendorName,
          sku: line.sku,
          productName,
          layer: "by-hand",
          confidence: 1,
          canonicalIngredientId: was,
          linkedLineItemIds: [],
          status: REFUSED,
          undoneAt: new Date(),
        })),
      })
    })
  }

  let failed: string | null = null
  if (target) {
    try {
      const r = await confirmSkuMatch({ lineItemId: line.id, canonicalIngredientId: target.id })
      lines = Math.max(lines, r.backfilled)
    } catch (err) {
      console.error("[invoice line] linking the new ingredient failed", err)
      failed = "The old link is off, but the new one didn't save. Try again."
    }
  }
  if (was !== null) await recost(accountId, was).catch((err) => console.warn("[invoice line] cost after change failed", err))
  await bustTags(["invoices", `account:${accountId}`])
  for (const path of ["/dashboard/invoices", "/m/invoices"]) revalidatePath(path, "layout")
  for (const path of ["/dashboard/ingredients", "/m/ingredients"]) revalidatePath(path, "layout")
  return failed ? { ok: false, error: failed } : { ok: true, lines }
}
