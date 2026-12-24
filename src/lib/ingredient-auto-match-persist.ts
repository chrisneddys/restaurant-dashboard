// The write-back half of the auto-match ladder. Turns the
// ingredient-auto-match-ladder.ts's `ResolvedGroup[]` into either real
// writes (canonical link + learned sku/alias + cost recompute, mirroring
// confirmSkuMatch) or shadow-only IngredientMatchDecision rows.
//
// Error isolation: each group's write-back is independent. One group's
// transaction failing increments the returned `failed` counter and moves on
// — it does not stop the rest of the batch, and it does not throw.

import { prisma } from "@/lib/prisma"
import { recomputeCanonicalCost } from "@/lib/ingredient-cost"
import { conversionForNewLink } from "@/lib/sku-conversion"
import { vendorMatchKey } from "@/lib/vendor-normalize"
import type { ResolvedGroup, SuggestedGroup } from "@/lib/ingredient-auto-match-core"

type PersistResult = {
  /** Groups whose write actually committed — the source of truth for the
   * ladder's autoExact/autoVector/autoLlm summary counts, NOT `resolved`
   * itself (which only says what the ladder proposed). */
  applied: ResolvedGroup[]
  costsUpdated: number
  failed: number
  /** SUGGESTED rows actually written — review-inbox pre-fill material. */
  suggested: number
}

/**
 * Record the ladder's declined-but-plausible picks as SUGGESTED decisions.
 *
 * These write NOTHING except the decision row: no line-item link, no learned
 * sku/alias, no cost recompute. A stale suggestion for the same group is
 * cleared first so repeat syncs replace rather than accumulate — the review
 * inbox wants the current best guess, not every guess ever made.
 *
 * Runs in shadow mode too: a suggestion is already only a proposal, so there
 * is no live/shadow distinction to draw.
 *
 * Never throws. A suggestion is a convenience; failing to record one must not
 * cost the caller a sync.
 */
async function persistSuggestions(
  accountId: string,
  suggestions: SuggestedGroup[]
): Promise<number> {
  let written = 0
  for (const s of suggestions) {
    try {
      // One transaction: a create that failed after the delete left the
      // group with no suggestion at all, and two syncs interleaving could
      // leave two.
      await prisma.$transaction([
        prisma.ingredientMatchDecision.deleteMany({
          where: { accountId, groupKey: s.group.groupKey, sku: s.group.sku, status: "SUGGESTED" },
        }),
        prisma.ingredientMatchDecision.create({
          data: {
            accountId,
            groupKey: s.group.groupKey,
            vendorName: s.group.vendorName,
            sku: s.group.sku,
            productName: s.group.productName,
            layer: s.layer,
            // A similarity score, not a model confidence — the column is
            // shared, and the `layer` prefix is what tells them apart.
            confidence: s.score,
            topScore: s.score,
            margin: null,
            reasoning: s.reasoning,
            model: s.model,
            candidates: s.candidates.map((c) => ({
              id: c.canonicalIngredientId,
              name: c.name,
              score: c.score,
            })),
            canonicalIngredientId: s.canonicalIngredientId,
            createdCanonical: false,
            linkedLineItemIds: [],
            linkedLineItemCount: 0,
            status: "SUGGESTED",
          },
        }),
      ])
      written++
    } catch (e) {
      console.warn(
        `[ingredient-auto-match] suggestion write failed for group ${s.group.groupKey}:`,
        e
      )
    }
  }
  return written
}

export async function persistResolvedGroups(input: {
  accountId: string
  ownerId: string
  resolved: ResolvedGroup[]
  suggestions?: SuggestedGroup[]
  shadow: boolean
}): Promise<PersistResult> {
  const { accountId, ownerId, resolved, shadow } = input
  const applied: ResolvedGroup[] = []
  let failed = 0

  const suggested = await persistSuggestions(accountId, input.suggestions ?? [])

  if (shadow) {
    for (const r of resolved) {
      try {
        await prisma.ingredientMatchDecision.create({ data: decisionData(accountId, r, "SHADOW") })
        applied.push(r)
      } catch (e) {
        console.warn(`[ingredient-auto-match] shadow decision write failed for group ${r.group.groupKey}:`, e)
        failed += r.group.lineItemIds.length
      }
    }
    return { applied, costsUpdated: 0, failed, suggested }
  }

  const touchedCanonicals = new Set<string>()
  const now = new Date()
  for (const r of resolved) {
    try {
      await prisma.$transaction(async (tx) => {
        // Only lines still unlinked, and only this account's: a link a
        // person (or an overlapping sync) made since the lines were read is
        // never overwritten.
        await tx.invoiceLineItem.updateMany({
          where: { id: { in: r.group.lineItemIds }, canonicalIngredientId: null, invoice: { accountId } },
          data: { canonicalIngredientId: r.canonicalIngredientId, matchSource: r.layer, matchedAt: now },
        })

        // Learn the match forward, mirroring confirmSkuMatch: sku when the
        // sample line has one, else an alias scoped to the sample line's
        // store.
        if (r.learn === false) {
          // Linked as they are; see `ResolvedGroup.learn`.
        } else if (r.group.sku) {
          const taught = await tx.ingredientSkuMatch.findMany({
            where: { canonicalIngredientId: r.canonicalIngredientId, accountId },
            orderBy: [{ confirmedAt: "desc" }, { id: "desc" }],
            select: { conversionFactor: true, fromUnit: true, toUnit: true },
          })
          await tx.ingredientSkuMatch.upsert({
            where: {
              // The account key, as confirmSkuMatch: a SKU taught by another
              // owner of this account is this account's row.
              accountId_vendorKey_sku: {
                accountId,
                vendorKey: vendorMatchKey(r.group.vendorName),
                sku: r.group.sku,
              },
            },
            update: {
              canonicalIngredientId: r.canonicalIngredientId,
              vendorName: r.group.vendorName,
              confirmedBy: ownerId,
              confirmedAt: now,
            },
            create: {
              ownerId,
              accountId,
              vendorName: r.group.vendorName,
              vendorKey: vendorMatchKey(r.group.vendorName),
              sku: r.group.sku,
              canonicalIngredientId: r.canonicalIngredientId,
              ...conversionForNewLink(r.group.unit, taught),
              confirmedBy: ownerId,
            },
          })
        } else if (r.group.storeId) {
          await tx.ingredientAlias.upsert({
            where: { storeId_rawName: { storeId: r.group.storeId, rawName: r.group.productName } },
            update: { canonicalIngredientId: r.canonicalIngredientId },
            create: {
              storeId: r.group.storeId,
              canonicalIngredientId: r.canonicalIngredientId,
              canonicalName: "",
              rawName: r.group.productName,
              conversionFactor: 1,
              fromUnit: r.group.unit ?? "unit",
              toUnit: r.group.unit ?? "unit",
            },
          })
        }

        await tx.ingredientMatchDecision.create({ data: decisionData(accountId, r, "APPLIED") })
      })
      applied.push(r)
      touchedCanonicals.add(r.canonicalIngredientId)
    } catch (e) {
      console.warn(`[ingredient-auto-match] write-back failed for group ${r.group.groupKey} — left for review:`, e)
      failed += r.group.lineItemIds.length
    }
  }

  let costsUpdated = 0
  for (const canonicalId of touchedCanonicals) {
    try {
      const res = await recomputeCanonicalCost(canonicalId)
      if (res.status === "updated") costsUpdated++
    } catch (e) {
      console.warn("[ingredient-auto-match] recomputeCanonicalCost failed:", e)
    }
  }

  return { applied, costsUpdated, failed, suggested }
}

function decisionData(accountId: string, r: ResolvedGroup, status: "APPLIED" | "SHADOW") {
  return {
    accountId,
    groupKey: r.group.groupKey,
    vendorName: r.group.vendorName,
    sku: r.group.sku,
    productName: r.group.productName,
    layer: r.layer,
    confidence: r.confidence,
    topScore: r.topScore,
    margin: r.margin,
    reasoning: r.reasoning,
    model: r.model,
    ...(r.candidates ? { candidates: r.candidates } : {}),
    canonicalIngredientId: r.canonicalIngredientId,
    createdCanonical: r.layer === "auto-new",
    linkedLineItemIds: r.group.lineItemIds,
    linkedLineItemCount: r.group.lineItemIds.length,
    status,
  }
}
