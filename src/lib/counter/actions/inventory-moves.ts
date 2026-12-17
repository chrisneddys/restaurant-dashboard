"use server"

import { revalidatePath } from "next/cache"
import { z } from "zod"
import { hasOwnerAccess } from "@/lib/auth"
import { getSession } from "@/lib/auth-scope"
import { prisma } from "@/lib/prisma"
import { layersFor, shelfTotal, unconverted, valuesFit } from "@/lib/counter/count-layers"
import { loadFinished } from "@/lib/counter/adapters/inventory-plain"
import { moveWhen, type Stretch } from "@/lib/counter/inventory-moves"
import { isWeekStartDay } from "@/lib/inventory/count-week"

/**
 * Moves between stores (owner's ask, 2026-12-17): record one, undo one, and
 * answer "Did this move?" No. Owners only. Both stores must be on the
 * caller's account (`accountId`, the tenancy boundary): one read of the two
 * stores by id and account, before anything is written. Each write is one
 * statement and one revalidate of the Inventory section (desk and phone), and
 * the inventory counter moves with it (`StockTransfer` and
 * `StockTransferDismissal` are inventory models), so every saved board is
 * rebuilt.
 *
 * The amount is entered in the item's own boxes, its CountItem layers, and
 * turned into recipe units by the inventory walk's own arithmetic
 * (`layersFor` + `shelfTotal`), so five cases is the same here as on a shelf.
 */

export type MoveResult = { ok: true; id?: string } | { ok: false; error: string }

const SIGNED_OUT = "You are signed out. Sign in again to do this."
const NOT_HERE = "That store is not on this account."
const SAME = "Pick the store it went to: it can't move to the same store."
const NONE = "Enter how many cases or bags were moved."
const NO_WEEK = "This store needs two finished inventories before a move can be put in a week."
const FAILED = "That didn't save. Try again."
/** A move's time from a "Did this move?" answer may reach back this far, no further. */
const HINT_BACK_DAYS = 200
const DAY_MS = 86_400_000

async function owner(): Promise<{ userId: string; accountId: string } | string> {
  const session = await getSession()
  if (!session?.user || !hasOwnerAccess(session.user.role)) return SIGNED_OUT
  return { userId: session.user.id, accountId: session.user.accountId }
}

/** Both stores, by id and account, in one read: true only when both are the caller's. */
async function bothStores(accountId: string, a: string, b: string): Promise<boolean> {
  const rows = await prisma.store.findMany({ where: { id: { in: [a, b] }, accountId }, select: { id: true } })
  return rows.length === 2
}

function revalidateInventory() {
  revalidatePath("/dashboard/count", "layout")
  revalidatePath("/m/count", "layout")
}

const RecordInput = z.object({
  fromStoreId: z.string().min(1),
  toStoreId: z.string().min(1),
  ingredientId: z.string().min(1),
  countItemId: z.string().min(1),
  /** One number per layer of the CountItem, as the walk takes them. */
  values: z.array(z.number().min(0).max(100_000)).min(1).max(4),
  /** The week on screen (its closing inventory's id), or null for the latest. */
  weekId: z.string().min(1).nullable(),
  /** "this": the week on screen; "last": the one before it. */
  when: z.enum(["this", "last"]),
  source: z.enum(["button", "hint"]),
  /** A "Did this move?" Yes: the time the question put inside both stores' weeks. */
  at: z.string().datetime().optional(),
})

/**
 * When the move happened. A "Did this move?" Yes brings its own time, inside
 * both stores' weeks (checked to be in the past and not too old). Otherwise
 * it is put in the sending store's week on screen ("This week") or the one
 * before ("Last week"), where the receiving store's week overlaps it most
 * (`moveWhen`). Null when that week does not exist.
 */
async function whenOf(accountId: string, input: z.infer<typeof RecordInput>, now: Date): Promise<Date | null> {
  if (input.source === "hint" && input.at) {
    const at = new Date(input.at)
    return at.getTime() <= now.getTime() && at.getTime() >= now.getTime() - HINT_BACK_DAYS * DAY_MS ? at : null
  }
  const finished = await loadFinished(accountId)
  const stretches = (storeId: string): Array<Stretch & { id: string }> => {
    const mine = finished.filter((c) => c.storeId === storeId).reverse()
    return mine.slice(1).map((c, i) => ({ id: c.id, from: new Date(mine[i].flowAt), to: new Date(c.flowAt) }))
  }
  const own = stretches(input.fromStoreId)
  if (own.length === 0) return null
  const shown = input.weekId ? own.findIndex((s) => s.id === input.weekId) : own.length - 1
  const i = (shown < 0 ? own.length - 1 : shown) - (input.when === "last" ? 1 : 0)
  if (i < 0) return null
  return moveWhen(own[i], stretches(input.toStoreId))
}

/** "Moved to another store", or "Yes" to "Did this move?". */
export async function recordMove(raw: z.input<typeof RecordInput>): Promise<MoveResult> {
  try {
    const who = await owner()
    if (typeof who === "string") return { ok: false, error: who }
    const parsed = RecordInput.safeParse(raw)
    if (!parsed.success) return { ok: false, error: NONE }
    const input = parsed.data
    if (input.fromStoreId === input.toStoreId) return { ok: false, error: SAME }
    const now = new Date()
    const [stores, item, at] = await Promise.all([
      bothStores(who.accountId, input.fromStoreId, input.toStoreId),
      prisma.countItem.findFirst({
        where: { id: input.countItemId, accountId: who.accountId, canonicalIngredientId: input.ingredientId, active: true, canonicalIngredient: { accountId: who.accountId } },
        select: { layers: true, canonicalIngredient: { select: { recipeUnit: true } } },
      }),
      whenOf(who.accountId, input, now),
    ])
    if (!stores) return { ok: false, error: NOT_HERE }
    const unit = item?.canonicalIngredient.recipeUnit
    if (!item || !unit) return { ok: false, error: "That item is not on this account's list." }
    const layers = layersFor(item.layers, unit)
    if (!valuesFit(layers, input.values)) return { ok: false, error: "Its boxes changed. Close this and try again." }
    const qty = shelfTotal(layers, input.values)
    if (!(qty > 0)) {
      const typed = unconverted(layers, input.values)
      return { ok: false, error: typed ? `${typed} has no size yet, so how much moved is not known. Add the size in Sizes and list.` : NONE }
    }
    if (!at) return { ok: false, error: NO_WEEK }
    const parts = layers.flatMap((l, i) => (input.values[i] > 0 && !l.unsized ? [{ label: l.label, qty: input.values[i] }] : []))
    const row = await prisma.stockTransfer.create({
      data: {
        fromStoreId: input.fromStoreId,
        toStoreId: input.toStoreId,
        canonicalIngredientId: input.ingredientId,
        qty,
        entered: { countItemId: input.countItemId, parts },
        occurredAt: at,
        source: input.source,
        createdByUserId: who.userId,
      },
      select: { id: true },
    })
    revalidateInventory()
    return { ok: true, id: row.id }
  } catch (err) {
    console.error("[inventory moves]", err)
    return { ok: false, error: FAILED }
  }
}

/** Undo: takes a move away, at both stores. Only one between two of the caller's stores. */
export async function undoMove(input: { moveId: string }): Promise<MoveResult> {
  try {
    const who = await owner()
    if (typeof who === "string") return { ok: false, error: who }
    if (typeof input?.moveId !== "string" || !input.moveId) return { ok: false, error: FAILED }
    const r = await prisma.stockTransfer.deleteMany({
      where: { id: input.moveId, fromStore: { accountId: who.accountId }, toStore: { accountId: who.accountId } },
    })
    if (r.count === 0) return { ok: false, error: "That move is already gone." }
    revalidateInventory()
    return { ok: true }
  } catch (err) {
    console.error("[inventory moves]", err)
    return { ok: false, error: FAILED }
  }
}

const DismissInput = z.object({
  fromStoreId: z.string().min(1),
  toStoreId: z.string().min(1),
  ingredientId: z.string().min(1),
  weekKey: z.string().refine(isWeekStartDay),
})

/** "No" to "Did this move?": the question is not asked again for that item, those stores and that week. */
export async function dismissMoveHint(raw: z.input<typeof DismissInput>): Promise<MoveResult> {
  try {
    const who = await owner()
    if (typeof who === "string") return { ok: false, error: who }
    const parsed = DismissInput.safeParse(raw)
    if (!parsed.success) return { ok: false, error: FAILED }
    const input = parsed.data
    if (input.fromStoreId === input.toStoreId) return { ok: false, error: SAME }
    const [stores, ing] = await Promise.all([
      bothStores(who.accountId, input.fromStoreId, input.toStoreId),
      prisma.canonicalIngredient.findFirst({ where: { id: input.ingredientId, accountId: who.accountId }, select: { id: true } }),
    ])
    if (!stores) return { ok: false, error: NOT_HERE }
    if (!ing) return { ok: false, error: "That item is not on this account's list." }
    const key = { fromStoreId: input.fromStoreId, toStoreId: input.toStoreId, canonicalIngredientId: input.ingredientId, weekKey: input.weekKey }
    await prisma.stockTransferDismissal.upsert({
      where: { fromStoreId_toStoreId_canonicalIngredientId_weekKey: key },
      create: { ...key, createdByUserId: who.userId },
      update: {},
    })
    revalidateInventory()
    return { ok: true }
  } catch (err) {
    console.error("[inventory moves]", err)
    return { ok: false, error: FAILED }
  }
}
