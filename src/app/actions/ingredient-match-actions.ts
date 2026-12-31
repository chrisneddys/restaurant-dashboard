// Server-only, not a server action: nothing in the browser calls these, so
// they are plain functions and cannot be invoked from outside the server.
// Browser saves go through `src/lib/counter/actions/`.
import "server-only"
import { getAuthScope } from "@/lib/auth-scope"
import { prisma } from "@/lib/prisma"
import { normalizeVendorName, vendorMatchKey } from "@/lib/vendor-normalize"
import { conversionForNewLink } from "@/lib/sku-conversion"
import { liftRefusal } from "@/lib/ingredient-refusals"
import { recomputeCanonicalCost } from "@/lib/ingredient-cost"
import { syncCanonicalEmbedding } from "@/lib/ingredient-embedding-sync"
import { revalidatePath } from "next/cache"
import { bustTags } from "@/lib/cache/cached"

/**
 * Confirm a (vendor, sku) → canonical match. Upserts the IngredientSkuMatch
 * row, then backfills every past InvoiceLineItem with that (vendor, sku) so
 * historical recipes light up too.
 *
 * If the line item has no SKU, falls back to creating an IngredientAlias so
 * string-based matching still works for skuless vendors.
 */
export async function confirmSkuMatch(input: {
  lineItemId: string
  canonicalIngredientId?: string
  newCanonical?: { name: string; defaultUnit: string; category?: string | null }
}): Promise<{ backfilled: number; canonicalIngredientId: string }> {
  const scope = await getAuthScope()
  if (!scope) throw new Error("Not authenticated")
  const { ownerId, accountId } = scope

  const li = await prisma.invoiceLineItem.findFirst({
    where: { id: input.lineItemId, invoice: { accountId } },
    select: {
      id: true,
      sku: true,
      productName: true,
      unit: true,
      invoice: { select: { vendorName: true, storeId: true } },
    },
  })
  if (!li) throw new Error("Line item not found")

  // No SKU — the link is a name learned for one store. Checked before anything
  // is created: a new ingredient left behind with nothing linked makes the
  // next try fail on its own name.
  if (!li.sku && !li.invoice.storeId) {
    throw new Error(
      "This invoice has no store assigned yet. Assign it first so the alias can be scoped."
    )
  }

  const vendor = normalizeVendorName(li.invoice.vendorName)

  let canonicalId = input.canonicalIngredientId
  if (!canonicalId && input.newCanonical) {
    const created = await prisma.canonicalIngredient.create({
      data: {
        ownerId,
        accountId,
        name: input.newCanonical.name.trim(),
        defaultUnit: input.newCanonical.defaultUnit,
        category: input.newCanonical.category ?? null,
      },
    })
    canonicalId = created.id
    await syncCanonicalEmbedding(created.id)
  }
  if (!canonicalId) throw new Error("canonicalIngredientId or newCanonical required")
  // The line item is scoped above, but the canonical it is being attached to
  // arrives from the caller and nothing else checks it. Without this, a
  // request could point this account's invoice lines and SKU match at another
  // account's ingredient — the monitoring audit would then count our lines
  // and spend under their canonical, and our ingredients page would render
  // their ingredient's name. `mergeCanonicalIngredients` already validates
  // both of its ids this way; this is the same check.
  const target = await prisma.canonicalIngredient.findFirst({
    where: { id: canonicalId, accountId },
    select: { id: true },
  })
  if (!target) throw new Error("Ingredient not found")
  const targetCanonicalId: string = canonicalId
  // Only once the link is learned: a failed save must not end the earlier "no".
  const linked = () =>
    liftRefusal(prisma, accountId, { vendorName: li.invoice.vendorName, sku: li.sku, productName: li.productName }, targetCanonicalId)

  if (li.sku) {
    const vendorKey = vendorMatchKey(li.invoice.vendorName)
    const taught = await prisma.ingredientSkuMatch.findMany({
      where: { canonicalIngredientId: targetCanonicalId, accountId },
      orderBy: [{ confirmedAt: "desc" }, { id: "desc" }],
      select: { conversionFactor: true, fromUnit: true, toUnit: true },
    })

    await prisma.ingredientSkuMatch.upsert({
      where: {
        // The account key: another owner of this account may have taught
        // this SKU, and the owner key would then miss their row and hit the
        // (accountId, vendorKey, sku) unique on create.
        accountId_vendorKey_sku: { accountId, vendorKey, sku: li.sku },
      },
      update: {
        canonicalIngredientId: targetCanonicalId,
        vendorName: vendor,
        confirmedBy: ownerId,
        confirmedAt: new Date(),
      },
      create: {
        ownerId,
        accountId,
        vendorName: vendor,
        vendorKey,
        sku: li.sku,
        canonicalIngredientId: targetCanonicalId,
        ...conversionForNewLink(li.unit, taught),
        confirmedBy: ownerId,
      },
    })
    await linked()

    // Backfill every past line for this (vendor, sku) — across every spelling
    // the vendor uses, not just the one on the invoice that was clicked.
    // Matching on the raw string meant a caps-spelled invoice template left
    // its own history unmatched, which is how five Vitco 15726 lines sat in
    // the review queue for six weeks after 15726 had already been matched.
    // Postgres cannot express vendorMatchKey, so filter the candidates here.
    const candidates = await prisma.invoiceLineItem.findMany({
      where: { sku: li.sku, canonicalIngredientId: null, invoice: { accountId } },
      select: { id: true, invoice: { select: { vendorName: true } } },
    })
    const backfillIds = candidates
      .filter((c) => vendorMatchKey(c.invoice.vendorName) === vendorKey)
      .map((c) => c.id)

    const backfill = backfillIds.length
      ? await prisma.invoiceLineItem.updateMany({
          where: { id: { in: backfillIds } },
          data: {
            canonicalIngredientId: targetCanonicalId,
            matchSource: "sku",
            matchedAt: new Date(),
          },
        })
      : { count: 0 }

    // Auto-derive canonical.costPerRecipeUnit from the newly-linked invoice.
    // No-ops when the canonical is locked, has no recipeUnit, or units don't convert.
    await recomputeCanonicalCost(targetCanonicalId).catch((e) => {
      console.warn("[confirmSkuMatch] recomputeCanonicalCost failed:", e)
    })

    // Lines were rematched: the saved price moves read them.
    await bustTags(["invoices", `account:${accountId}`])
    revalidatePath("/dashboard/ingredients")
    revalidatePath("/dashboard/menu/catalog")
    revalidatePath("/dashboard/recipes")
    return { backfilled: backfill.count, canonicalIngredientId: targetCanonicalId }
  }

  // No SKU — fall back to IngredientAlias so name matching kicks in.
  const storeId = li.invoice.storeId as string // checked at the top

  await prisma.ingredientAlias.upsert({
    where: {
      storeId_rawName: { storeId, rawName: li.productName },
    },
    update: { canonicalIngredientId: targetCanonicalId },
    create: {
      storeId,
      canonicalIngredientId: targetCanonicalId,
      canonicalName: "",
      rawName: li.productName,
      conversionFactor: 1,
      fromUnit: li.unit ?? "unit",
      toUnit: li.unit ?? "unit",
    },
  })
  await linked()

  const backfill = await prisma.invoiceLineItem.updateMany({
    where: {
      // As a new bill reads it: the name in any case.
      productName: { equals: li.productName, mode: "insensitive" },
      canonicalIngredientId: null,
      invoice: { accountId, storeId },
    },
    data: {
      canonicalIngredientId: targetCanonicalId,
      matchSource: "alias",
      matchedAt: new Date(),
    },
  })

  await recomputeCanonicalCost(targetCanonicalId).catch((e) => {
    console.warn("[confirmSkuMatch/alias] recomputeCanonicalCost failed:", e)
  })
  await syncCanonicalEmbedding(targetCanonicalId)

  await bustTags(["invoices", `account:${accountId}`])
  revalidatePath("/dashboard/ingredients")
  revalidatePath("/dashboard/menu/catalog")
  revalidatePath("/dashboard/recipes")
  return { backfilled: backfill.count, canonicalIngredientId: targetCanonicalId }
}
