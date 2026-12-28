"use server"

import { revalidatePath } from "next/cache"
import { z } from "zod"
import { hasOwnerAccess } from "@/lib/auth"
import { getSession } from "@/lib/auth-scope"
import { prisma } from "@/lib/prisma"
import { MAX_LAYERS, layersFor, shelfTotal, unconverted, valuesFit } from "@/lib/counter/count-layers"
import { loadFinished } from "@/lib/counter/adapters/inventory-plain"
import { planMove } from "@/lib/counter/inventory-moves"
import { isWeekStartDay } from "@/lib/inventory/count-week"

/**
 * Moves between stores (owner's ask, 2026-12-17): record one, undo one, and
 * answer "Did this move?" No. Owners only. Both stores must be on the
 * caller's account (`accountId`, the tenancy boundary): one read of the two
 * stores by id and account, before anything is written. Each write is one
 * statement and one revalidate of the Inventory section (desk and phone),
 * except a recorded move (below), and the inventory counter moves with it (`StockTransfer` and
 * `StockTransferDismissal` are inventory models), so every saved board is
 * rebuilt.
 *
 * The amount is entered in the item's own boxes, its CountItem layers, and
 * turned into recipe units by the inventory walk's own arithmetic
 * (`layersFor` + `shelfTotal`), so five cases is the same here as on a shelf.
 *
 * Recording a move is one transaction of three statements, so a fast double
 * tap (or a retried request) saves one move, not two: it takes a lock for the
 * user, looks for the same move by the same user in the last
 * `SAME_MOVE_SECONDS`, and only then writes. A second one finds the first and
 * hands back its id. No table change: the lock is Postgres' own
 * (`pg_advisory_xact_lock`, as starting an inventory does).
 */

export type MoveResult = { ok: true; id?: string } | { ok: false; error: string }

const SIGNED_OUT = "You are signed out. Sign in again to do this."
const NOT_HERE = "That store is not on this account."
const SAME = "Pick the store it went to: it can't move to the same store."
const NONE = "Enter how many cases or bags were moved."
const NO_WEEK = "This store needs two finished inventories before a move can be put in a week."
const NO_BEFORE = "There is no finished week before that one. Pick another."
const GONE_WEEK = "That week is not on this store any more. Close this and try again."
const STALE = "This question is out of date. Close it and look again."
const FAILED = "That didn't save. Try again."
/** The same move by the same person this soon after the last is the same tap twice: saved once. */
const SAME_MOVE_SECONDS = 10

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
  values: z.array(z.number().min(0).max(100_000)).min(1).max(MAX_LAYERS),
  /** The week on screen (its closing inventory's id), or null for the latest. An id the store does not have is refused. */
  weekId: z.string().min(1).nullable(),
  /** "since": after the store's last inventory; "week": the week on screen; "before": the one before it (`MoveWhen`). */
  when: z.enum(["since", "week", "before"]),
  source: z.enum(["button", "hint"]),
  /** A "Did this move?" Yes: the time the question put the move at. Checked to be inside that week. */
  at: z.string().datetime().optional(),
})

/**
 * When the move happened, from both stores' finished inventories (one read)
 * by `planMove`, the same rule the sheet's note uses: "since" is now, in both
 * stores' open stretches; a week is placed in the receiving store's stretch
 * (a week or its open one) that overlaps it most. A "Did this move?" Yes
 * names the sending store's week it was asked about (`weekId`) and its time:
 * a time outside that week means the question is stale, and is refused; the
 * time saved is the rule's, worked out here again. A string is a refusal.
 */
async function whenOf(accountId: string, input: z.infer<typeof RecordInput>, now: Date): Promise<Date | string> {
  const finished = await loadFinished(accountId)
  const marksOf = (storeId: string) => finished.filter((c) => c.storeId === storeId).reverse()
  const own = marksOf(input.fromStoreId)
  const end = input.weekId ? own.findIndex((c) => c.id === input.weekId) : own.length - 1
  if (input.weekId && end < 0) return GONE_WEEK
  const sender = own.map((c) => new Date(c.flowAt))
  if (input.source === "hint") {
    if (input.when !== "week" || !input.weekId || !input.at) return STALE
    if (end < 1) return NO_WEEK
    const at = new Date(input.at)
    if (at < sender[end - 1] || at >= sender[end]) return STALE
  }
  const placed = planMove({ when: input.when, sender, end, receiver: marksOf(input.toStoreId).map((c) => new Date(c.flowAt)), now })
  if (!placed) return input.when === "before" && own.length >= 2 ? NO_BEFORE : NO_WEEK
  return placed.at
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
      return { ok: false, error: typed ? `${typed} has no size yet, so how much moved is not known. Add the size in Items & sizes.` : NONE }
    }
    if (typeof at === "string") return { ok: false, error: at }
    const parts = layers.flatMap((l, i) => (input.values[i] > 0 && !l.unsized ? [{ label: l.label, qty: input.values[i] }] : []))
    const same = { fromStoreId: input.fromStoreId, toStoreId: input.toStoreId, canonicalIngredientId: input.ingredientId, qty, createdByUserId: who.userId }
    const row = await prisma.$transaction(async (tx) => {
      // One at a time per person: a second tap waits here, then finds the first.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`stock-transfer:${who.userId}`}))`
      const again = await tx.stockTransfer.findFirst({
        where: { ...same, createdAt: { gte: new Date(now.getTime() - SAME_MOVE_SECONDS * 1000) } },
        select: { id: true },
      })
      if (again) return { id: again.id, saved: false }
      const made = await tx.stockTransfer.create({
        data: { ...same, entered: { countItemId: input.countItemId, parts }, occurredAt: at, source: input.source, createdAt: now },
        select: { id: true },
      })
      return { id: made.id, saved: true }
    })
    if (row.saved) revalidateInventory()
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
