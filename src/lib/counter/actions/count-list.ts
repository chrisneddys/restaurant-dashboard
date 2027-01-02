"use server"

import { revalidatePath } from "next/cache"
import { z } from "zod"
import { Prisma } from "@/generated/prisma/client"
import { hasOwnerAccess } from "@/lib/auth"
import { getSession } from "@/lib/auth-scope"
import { MAX_LAYERS, COUNT_AREAS, layersFor, normalizeArea, type Layer } from "@/lib/counter/count-layers"
import type { ActionResult } from "@/lib/counter/actions/count"
import { OWNER_SIGNED_OUT } from "@/lib/inventory/count-closed"
import { REFUSALS } from "@/lib/inventory/count-refusals"
import { savePack } from "@/lib/inventory/pack-save"
import { bustTags } from "@/lib/cache/cached"
import { alertsCacheTag } from "@/lib/alerts/cache-tag"
import { bumpChecksGen } from "@/lib/checks/state-gate"
import { sameItem } from "@/lib/inventory/not-buying"
import { placedOrder } from "@/lib/inventory/walk-order"
import { prisma } from "@/lib/prisma"

/**
 * Items & sizes, everything but a size: the order of the walk, where an item
 * is kept, what the app says it in, whether part of a box can be entered,
 * whether a store is buying it, and putting an item back on the list. None of these can change how much a box
 * holds; that is `saveCountItemSetup` alone. Owners only, and every row is
 * matched on `accountId`, the tenancy boundary.
 */

const GONE = "That item isn't on your inventory list"
const STALE = "Its boxes were changed since this page opened. Open it again."

async function ownerAccount(): Promise<string | null> {
  const session = await getSession()
  return session?.user && hasOwnerAccess(session.user.role) ? session.user.accountId : null
}

function failed(err: unknown): ActionResult {
  if (err instanceof z.ZodError) return { ok: false, error: err.issues[0]?.message ?? "Check the form" }
  console.error("[count list action]", err)
  return { ok: false, error: REFUSALS.saveFailed }
}

function revalidateCount() {
  revalidatePath("/dashboard/count", "layout")
  revalidatePath("/m/count", "layout")
}

const Order = z.array(z.string().min(1)).min(1).max(500).refine((ids) => new Set(ids).size === ids.length, "The same item is in that order twice")

/** Puts one place's items in the order given, for the owner's list and the crew's walk alike. One statement. */
export async function orderCountItems(ids: string[]): Promise<ActionResult> {
  try {
    const accountId = await ownerAccount()
    if (!accountId) return { ok: false, error: OWNER_SIGNED_OUT }
    const rows = placedOrder(Order.parse(ids)).map((r) => Prisma.sql`(${r.id}, ${r.sortOrder}::int)`)
    const moved = await prisma.$executeRaw`
      UPDATE "CountItem" AS c SET "sortOrder" = v.n, "updatedAt" = now()
      FROM (VALUES ${Prisma.join(rows)}) AS v(id, n)
      WHERE c.id = v.id AND c."accountId" = ${accountId} AND c.active`
    if (moved === 0) return { ok: false, error: GONE }
    revalidateCount()
    return { ok: true }
  } catch (err) {
    return failed(err)
  }
}

/** Undo for "Take it off the list": the same row, so its boxes and its place in the walk come back with it. */
export async function restoreCountItem(id: string): Promise<ActionResult> {
  try {
    const accountId = await ownerAccount()
    if (!accountId) return { ok: false, error: OWNER_SIGNED_OUT }
    const res = await prisma.countItem.updateMany({ where: { id: z.string().min(1).parse(id), accountId }, data: { active: true } })
    if (res.count === 0) return { ok: false, error: GONE }
    revalidateCount()
    return { ok: true }
  } catch (err) {
    return failed(err)
  }
}

const Details = z.object({
  id: z.string().min(1),
  area: z.preprocess((v) => (typeof v === "string" ? normalizeArea(v) : v), z.enum(COUNT_AREAS.map((a) => a.id) as [string, ...string[]], { message: "Pick a place" })).optional(),
  /** Whether part of one can be entered, a box each, in the order they are kept. */
  quarters: z.array(z.boolean()).max(MAX_LAYERS).optional(),
  /** The box the app says it in, by name; null lets the app pick. */
  say: z.string().max(40).nullable().optional(),
})

const key = (l: string) => l.trim().toLowerCase()
const json = (layers: Layer[]) => layers as unknown as Prisma.InputJsonValue

/** The layers with `say` moved to the box of that name, or taken off. */
function saidIn(layers: Layer[], say: string | null): Layer[] {
  return layers.map(({ say: _was, ...l }) => (say !== null && !l.unsized && key(l.label) === key(say) ? { ...l, say: true } : l))
}

/** Saves what was tapped on "Names and more". Sizes are written back exactly as they were. */
export async function setCountItemDetails(input: z.input<typeof Details>): Promise<ActionResult> {
  try {
    const accountId = await ownerAccount()
    if (!accountId) return { ok: false, error: OWNER_SIGNED_OUT }
    const v = Details.parse(input)
    const item = await prisma.countItem.findFirst({
      where: { id: v.id, accountId },
      select: { id: true, area: true, layers: true, canonicalIngredientId: true, canonicalIngredient: { select: { recipeUnit: true } } },
    })
    if (!item) return { ok: false, error: GONE }
    const unit = item.canonicalIngredient.recipeUnit
    if (!unit) return { ok: false, error: "This ingredient has no recipe unit yet" }

    let layers = layersFor(item.layers, unit)
    if (v.quarters) {
      if (v.quarters.length !== layers.length) return { ok: false, error: STALE }
      layers = layers.map((l, i) => ({ ...l, quarters: v.quarters![i] }))
    }
    const { say } = v
    if (say !== undefined) {
      if (say !== null && !layers.some((l) => !l.unsized && key(l.label) === key(say))) return { ok: false, error: STALE }
      layers = saidIn(layers, say)
    }

    const area = v.area !== undefined && v.area !== normalizeArea(item.area) ? v.area : null
    const [others, last] = await Promise.all([
      area !== null || say !== undefined
        ? prisma.countItem.findMany({ where: { accountId, canonicalIngredientId: item.canonicalIngredientId, id: { not: item.id } }, select: { id: true, area: true, active: true, layers: true } })
        : [],
      area !== null ? prisma.countItem.findFirst({ where: { accountId, active: true }, orderBy: { sortOrder: "desc" }, select: { sortOrder: true } }) : null,
    ])
    const clash = area === null ? undefined : others.find((o) => normalizeArea(o.area) === area)
    if (clash?.active) return { ok: false, error: "It's already on the list there" }

    const writes = [
      ...(clash ? [prisma.countItem.delete({ where: { id: clash.id } })] : []),
      // The same item kept in another place is said in the same word.
      ...(say === undefined ? [] : others.flatMap((o) => {
        const was = layersFor(o.layers, unit)
        const next = saidIn(was, say)
        return o === clash || JSON.stringify(next) === JSON.stringify(was) ? [] : [prisma.countItem.update({ where: { id: o.id }, data: { layers: json(next) } })]
      })),
      prisma.countItem.update({
        where: { id: item.id },
        data: { ...(v.quarters || say !== undefined ? { layers: json(layers) } : {}), ...(area === null ? {} : { area, sortOrder: (last?.sortOrder ?? 0) + 10 }) },
      }),
    ]
    // A new word is on every page that says a price or an amount; `savePack`
    // is what makes those read again. No copy of a size changes here.
    if (say !== undefined) await savePack(accountId, item.canonicalIngredientId, { recipeUnitsPerCase: null, innerPacksPerCase: null, factors: [] }, writes)
    else await prisma.$transaction(writes)
    revalidateCount()
    return { ok: true }
  } catch (err) {
    return failed(err)
  }
}

const Buying = z.object({ ingredientId: z.string().min(1), storeId: z.string().min(1), paused: z.boolean() })

/** Turned back on within this, it was a slip: the alerts it closed open again. */
const SLIP_MS = 60 * 60_000

/**
 * "Not buying for now", for one item at one store (#582). On: nothing asks for
 * it (`loadNotBuying`), and the crew's open alerts about it close. Off: all of
 * it comes back.
 */
export async function setNotBuying(input: z.input<typeof Buying>): Promise<ActionResult> {
  try {
    const accountId = await ownerAccount()
    if (!accountId) return { ok: false, error: OWNER_SIGNED_OUT }
    const { ingredientId, storeId, paused } = Buying.parse(input)
    const [store, all] = await Promise.all([
      prisma.store.findFirst({ where: { id: storeId, accountId }, select: { id: true } }),
      prisma.canonicalIngredient.findMany({ where: { accountId }, select: { id: true, name: true, category: true, recipeUnit: true } }),
    ])
    const item = all.find((i) => i.id === ingredientId)
    if (!store || !item) return { ok: false, error: GONE }
    // Bought from two vendors it can be on file twice, and one tap is for both.
    const ids = sameItem(item, all)
    const these = { storeId, canonicalIngredientId: { in: ids } }
    const alerts = { storeId, source: "STORE_CHECK", target: "INGREDIENT", targetId: { in: ids }, dedupeKey: { startsWith: "CREW_SUPPLY:" } } as const
    await prisma.$transaction(async (tx) => {
      const was = await tx.notBuying.findFirst({ where: these, orderBy: { since: "desc" }, select: { since: true } })
      if (paused) {
        const since = was?.since ?? new Date()
        await tx.notBuying.createMany({ data: ids.map((canonicalIngredientId) => ({ storeId, canonicalIngredientId, since })), skipDuplicates: true })
        await tx.alert.updateMany({ where: { ...alerts, status: "OPEN" }, data: { status: "ACKNOWLEDGED", acknowledgedAt: since } })
      } else if (was) {
        await tx.notBuying.deleteMany({ where: these })
        if (Date.now() - was.since.getTime() < SLIP_MS) {
          await tx.alert.updateMany({ where: { ...alerts, status: "ACKNOWLEDGED", acknowledgedAt: was.since }, data: { status: "OPEN", acknowledgedAt: null } })
        }
      }
    })
    await Promise.all([bustTags([alertsCacheTag(accountId)]), bumpChecksGen()])
    revalidateCount()
    for (const path of ["/dashboard/checks", "/m/checks", "/dashboard/invoices", "/m/invoices"]) revalidatePath(path, "layout")
    return { ok: true }
  } catch (err) {
    return failed(err)
  }
}
