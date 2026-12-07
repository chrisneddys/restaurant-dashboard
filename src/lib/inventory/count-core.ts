import type { Prisma } from "@/generated/prisma/client"
import { prisma } from "@/lib/prisma"
import { applyCalibrationUpdatesForCount } from "@/lib/inventory/calibration-update"
import {
  loadStoreInventoryContext,
  runningOnHandFromContext,
} from "@/lib/inventory/store-inventory-context"
import { UNCONVERTED_UNIT } from "@/lib/inventory/anchor-line"
import { COUNT_CLOSED, COUNT_MOVED } from "@/lib/inventory/count-closed"
import { WEEK_DONE, countDay, countWeekStart } from "@/lib/inventory/count-week"
import { CHANGE_CLOSED, CHANGE_KEY, CHANGE_NOT_SENT, CHANGE_SETUP, readChanges, type ChangeWhy, type CountChange } from "@/lib/inventory/count-changes"
import { dayLabel } from "@/lib/checks/time"
import { describeShelf, layersFor, shelfTotal, unconverted, valuesFit } from "@/lib/counter/count-layers"

/**
 * The weekly count's three writes (open, save one stop, finish), with no
 * idea who is asking. Two callers decide that and nothing else: the owner's
 * server actions (`actions/count.ts`, a signed-in owner) and the crew routes
 * (`/api/checks/<code>/count/*`, a PIN pass for one store). Both pass the
 * account they proved, and a crew caller also passes its store, so a count is
 * only ever reached through `store: { accountId }` and, for crew, that store.
 * One body means a crew count and an owner's count cannot add a shelf up
 * differently.
 */

export { CHANGE_CLOSED, COUNT_CLOSED, COUNT_MOVED, WEEK_DONE }

export type CountResult = { ok: true; id?: string } | { ok: false; error: string }

/** Counts left open this long are dropped rather than resumed. */
export const STALE_OPEN_DAYS = 7
const DAY_MS = 86_400_000

/** Whose count this is to reach. `storeId` narrows it to one store (crew). */
export type CountScope = { accountId: string; storeId?: string }

const countWhere = (id: string, scope: CountScope) => ({
  id,
  store: { accountId: scope.accountId },
  ...(scope.storeId ? { storeId: scope.storeId } : {}),
})

export type WeekCount = { id: string; at: Date; by: string | null }

/**
 * The store's finished count for this week, if there is one. While there is,
 * no other count can be opened or finished for the store (`count-week.ts`).
 */
export async function countDoneThisWeek(
  scope: { accountId: string; storeId: string },
  db: Pick<typeof prisma, "stockCount"> = prisma,
  now = new Date(),
): Promise<WeekCount | null> {
  const done = await db.stockCount.findFirst({
    where: {
      storeId: scope.storeId,
      store: { accountId: scope.accountId },
      status: "COMPLETED",
      countedAt: { gte: countWeekStart(now) },
    },
    orderBy: { countedAt: "desc" },
    select: {
      id: true,
      countedAt: true,
      countedByCrewMember: { select: { firstName: true, lastName: true } },
      countedByUser: { select: { name: true } },
    },
  })
  if (!done) return null
  const crew = done.countedByCrewMember
  return {
    id: done.id,
    at: done.countedAt,
    by: crew ? [crew.firstName, crew.lastName].filter(Boolean).join(" ") : (done.countedByUser?.name ?? null),
  }
}

/**
 * Who counted and which day, for "This week's count is in". The day is the
 * count week's own: a count finished at 1:30 am Monday reads Sunday, the
 * night it counted, the same way the week itself is cut.
 */
export function weekDoneView(done: WeekCount): { by: string | null; day: string } {
  return { by: done.by, day: dayLabel(countDay(done.at)) }
}

/**
 * Opens this week's count for a store, or picks up the one already open.
 * The caller has already proved the store is theirs.
 */
export async function openCount(input: {
  storeId: string
  accountId: string
  userId: string
  crewMemberId?: string
}): Promise<{ id: string; created: boolean } | { weekDone: true }> {
  const scope = { accountId: input.accountId, storeId: input.storeId }
  // One count a week: with this week's already in, nothing opens or resumes.
  if (await countDoneThisWeek(scope)) return { weekDone: true }
  const cutoff = new Date(Date.now() - STALE_OPEN_DAYS * DAY_MS)
  const findOpen = (db: Pick<typeof prisma, "stockCount">) =>
    db.stockCount.findFirst({
      where: { storeId: input.storeId, status: "IN_PROGRESS", startedAt: { gte: cutoff } },
      orderBy: { startedAt: "desc" },
      select: { id: true },
    })
  // Almost every call: the count is already open, and this is the only query.
  const open = await findOpen(prisma)
  if (open) return { id: open.id, created: false }
  // Two people starting the same store's count at the same moment would each
  // find none and each create one, splitting the count in two. The store's
  // lock makes the second wait, look again, and join the first.
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`stock-count:${input.storeId}`}))`
    // Someone may have finished the week's count while this waited.
    if (await countDoneThisWeek(scope, tx)) return { weekDone: true as const }
    const again = await findOpen(tx)
    if (again) return { id: again.id, created: false }
    // A count opened weeks ago and never finished is not this week's count.
    await tx.stockCount.updateMany({
      where: { storeId: input.storeId, status: "IN_PROGRESS", startedAt: { lt: cutoff } },
      data: { status: "ABANDONED" },
    })
    const created = await tx.stockCount.create({
      data: {
        storeId: input.storeId,
        countedByUserId: input.userId,
        countedByCrewMemberId: input.crewMemberId ?? null,
        countedAt: new Date(),
        status: "IN_PROGRESS",
      },
      select: { id: true },
    })
    return { id: created.id, created: true }
  })
}

/** The numbers typed per stop on a line, as saved. Anything that is not a list of numbers is left out. */
function stopsOf(breakdown: unknown): Record<string, number[]> {
  const out: Record<string, number[]> = {}
  if (breakdown && typeof breakdown === "object" && !Array.isArray(breakdown)) {
    for (const [k, val] of Object.entries(breakdown as Record<string, unknown>)) {
      if (Array.isArray(val)) out[k] = val.map((n) => (typeof n === "number" ? n : 0))
    }
  }
  return out
}

const sameValues = (a: ReadonlyArray<number> | null | undefined, b: ReadonlyArray<number> | null | undefined) =>
  (a == null && b == null) || (a != null && b != null && a.length === b.length && a.every((n, i) => n === b[i]))

type Shelf = { kept: Record<string, number[]>; total: number; partial: boolean; note: string }

/**
 * One ingredient's line from its stops. The same ingredient can be counted at
 * two stops (beef in the walk-in, pressed patties on the line), so the line's
 * total is every stop's shelf added together, each through its own layers. A
 * stop removed in setup, or whose layers changed since it was counted, drops
 * out: its old numbers would add to the wrong total.
 */
async function shelfOf(
  db: Pick<Prisma.TransactionClient, "countItem">,
  input: { accountId: string; canonicalIngredientId: string; recipeUnit: string; stops: Record<string, number[]> },
): Promise<Shelf> {
  const rows = await db.countItem.findMany({
    where: { accountId: input.accountId, canonicalIngredientId: input.canonicalIngredientId, active: true, id: { in: Object.keys(input.stops) } },
    select: { id: true, layers: true },
  })
  const kept: Record<string, number[]> = {}
  let total = 0
  const notes: string[] = []
  let partial = false
  for (const s of rows) {
    const layers = layersFor(s.layers, input.recipeUnit)
    const vals = input.stops[s.id]
    if (!valuesFit(layers, vals)) continue
    kept[s.id] = vals
    total += shelfTotal(layers, vals)
    const left = unconverted(layers, vals)
    if (left) partial = true
    notes.push(describeShelf(layers, vals) + (left ? ` (${left} not in the total: no size set)` : ""))
  }
  return { kept, total, partial, note: notes.join("; ").slice(0, 500) }
}

/**
 * Saves one stop of the walk; the line's total is every stop of that
 * ingredient added together (`shelfOf`).
 *
 * `values: null` takes the stop back to "not counted" (Undo of a first
 * count): the stop leaves the line, and a line with no stops left is removed.
 *
 * `was` is what the phone believes is saved for this stop (null for "not
 * counted"). With it the save is compare-and-set: if the stop already holds
 * `values` the save was applied before and is answered ok without writing
 * (a double tap or a retried request of "I found more" adds once, not
 * twice), and if it holds anything other than `was`, someone else counted in
 * between and nothing is written (`COUNT_MOVED`). Without `was` the save
 * replaces whatever is there, as it always has.
 */
export async function saveCountStop(
  scope: CountScope,
  v: { countId: string; countItemId: string; values: number[] | null; was?: number[] | null },
): Promise<CountResult> {
  const owner = scope
  const [count, item] = await Promise.all([
    prisma.stockCount.findFirst({
      where: countWhere(v.countId, scope),
      select: { id: true, storeId: true, status: true, startedAt: true },
    }),
    prisma.countItem.findFirst({
      where: { id: v.countItemId, accountId: owner.accountId },
      select: { id: true, canonicalIngredientId: true, canonicalIngredient: { select: { name: true, recipeUnit: true, caseUnit: true, recipeUnitsPerCase: true, innerPackUnit: true, innerPacksPerCase: true } } },
    }),
  ])
  if (!count) return { ok: false, error: "That inventory isn't on your account" }
  if (count.status !== "IN_PROGRESS") return { ok: false, error: COUNT_CLOSED }
  if (!item) return { ok: false, error: "That item isn't on your inventory list" }
  const ing = item.canonicalIngredient
  if (!ing.recipeUnit) return { ok: false, error: `${ing.name} has no recipe unit yet` }

  const lineKey = { stockCountId_canonicalIngredientId: { stockCountId: count.id, canonicalIngredientId: item.canonicalIngredientId } }
  const existing = await prisma.stockCountLine.findUnique({
    where: lineKey,
    select: { breakdown: true, estimatedQtyAtCount: true },
  })
  const breakdown = stopsOf(existing?.breakdown)
  if (v.was !== undefined) {
    const now = breakdown[item.id] ?? null
    if (sameValues(now, v.values)) return { ok: true }
    if (!sameValues(now, v.was)) return { ok: false, error: COUNT_MOVED }
  }
  if (v.values) breakdown[item.id] = v.values
  else delete breakdown[item.id]

  const shelf = await shelfOf(prisma, { accountId: owner.accountId, canonicalIngredientId: item.canonicalIngredientId, recipeUnit: ing.recipeUnit, stops: breakdown })
  if (v.values && !shelf.kept[item.id]) return { ok: false, error: "This item's setup changed. Reload and enter it again" }
  // Back to "not counted", and no other stop of this ingredient is counted: the line goes.
  if (Object.keys(shelf.kept).length === 0) {
    await prisma.stockCountLine.deleteMany({ where: { stockCountId: count.id, canonicalIngredientId: item.canonicalIngredientId } })
    return { ok: true }
  }
  const { partial } = shelf

  // The model's expectation, only once a finished count anchors it — before
  // that it integrates from the first invoice and teaches the model nothing.
  // A total missing its trays or chubs would teach the model a false
  // shortfall, so a partly converted count never anchors it.
  let estimate: number | null = partial ? null : (existing?.estimatedQtyAtCount ?? null)
  if (estimate === null && !partial) {
    const ctx = await loadStoreInventoryContext({ storeId: count.storeId, accountId: owner.accountId, asOf: count.startedAt })
    const r = runningOnHandFromContext(ctx, { id: item.canonicalIngredientId, name: ing.name, recipeUnit: ing.recipeUnit, caseUnit: ing.caseUnit, recipeUnitsPerCase: ing.recipeUnitsPerCase, innerPackUnit: ing.innerPackUnit, innerPacksPerCase: ing.innerPacksPerCase })
    if (r.baseAt && Number.isFinite(r.onHand)) estimate = r.onHand
  }

  const data = {
    qtyInRecipeUnit: shelf.total,
    nativeQty: shelf.total,
    // A partly converted line is kept for the record but never anchors on-hand.
    nativeUnit: partial ? UNCONVERTED_UNIT : ing.recipeUnit,
    note: shelf.note,
    breakdown: shelf.kept as Prisma.InputJsonValue,
  }
  await prisma.stockCountLine.upsert({
    where: lineKey,
    create: { stockCountId: count.id, canonicalIngredientId: item.canonicalIngredientId, ...data, estimatedQtyAtCount: estimate },
    update: { ...data, ...(partial ? { estimatedQtyAtCount: null } : existing?.estimatedQtyAtCount == null && estimate !== null ? { estimatedQtyAtCount: estimate } : {}) },
  })
  return { ok: true }
}

/** Until when a count finished at `countedAt` can still be changed: the moment its count week turns over. */
export function changeOpenUntil(countedAt: Date): Date {
  return new Date(countWeekStart(countedAt).getTime() + 7 * DAY_MS)
}

/** Who is changing a sent count: an owner (`userId`) or a crew member with a count pass (`crewMemberId`). */
export type ChangeBy = { name: string; userId?: string; crewMemberId?: string }

/**
 * Changes one item on a count that was already sent, until the count's week
 * turns over. The count stays the week's one finished count: nothing is
 * reopened and no new count is made. The caller has proved who is asking
 * (an owner, or a crew member holding a count pass for the count's store).
 *
 * The line is re-added from its stops exactly as a save adds it (`shelfOf`),
 * and who, when, why and the before and after are appended to the line
 * (`count-changes.ts`). Like a save that names what it replaces, it lands
 * only on `was` and only once: the same change arriving twice records one
 * change, and a change made over someone else's writes nothing. The store's
 * lock makes two changes to one line take turns, so neither's record is lost.
 *
 * WHAT IT DOES NOT RE-RUN, ON PURPOSE.
 * - Running on-hand, the shelf, the draft order and next week's expectation
 *   all read the finished count's `qtyInRecipeUnit` when they are asked, so
 *   they use the new amount from the next page load. Nothing to re-run.
 * - Calibration (`applyCalibrationUpdatesForCount`) is NOT run again. It ran
 *   once when the count was sent and folded this line into a running mean,
 *   a sample count and a streak (`IngredientModelState`), without keeping
 *   what those were before. Running it again would count the same week
 *   twice; taking the first run back is not possible without the state it
 *   replaced, and there is no column for that. So the model keeps the one
 *   sample it took from the number as sent. The line's
 *   `estimatedQtyAtCount` (what was expected then) is left as it was; a line
 *   first counted by a change gets none, since no expectation was taken.
 */
export async function changeSentCount(
  scope: CountScope,
  by: ChangeBy,
  v: { countId: string; countItemId: string; values: number[]; was: number[] | null; why: ChangeWhy },
  now = new Date(),
): Promise<CountResult> {
  const [count, item] = await Promise.all([
    prisma.stockCount.findFirst({
      where: countWhere(v.countId, scope),
      select: { id: true, storeId: true, status: true, countedAt: true },
    }),
    prisma.countItem.findFirst({
      where: { id: v.countItemId, accountId: scope.accountId, active: true },
      select: { id: true, canonicalIngredientId: true, canonicalIngredient: { select: { name: true, recipeUnit: true } } },
    }),
  ])
  if (!count) return { ok: false, error: "That inventory isn't on your account" }
  if (count.status !== "COMPLETED") return { ok: false, error: CHANGE_NOT_SENT }
  if (now.getTime() >= changeOpenUntil(count.countedAt).getTime()) return { ok: false, error: CHANGE_CLOSED }
  if (!item) return { ok: false, error: "That item isn't on your inventory list" }
  const unit = item.canonicalIngredient.recipeUnit
  if (!unit) return { ok: false, error: `${item.canonicalIngredient.name} has no recipe unit yet` }

  const lineKey = { stockCountId_canonicalIngredientId: { stockCountId: count.id, canonicalIngredientId: item.canonicalIngredientId } }
  return prisma.$transaction(async (tx): Promise<CountResult> => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`stock-count:${count.storeId}`}))`
    const existing = await tx.stockCountLine.findUnique({ where: lineKey, select: { breakdown: true, qtyInRecipeUnit: true } })
    const stops = stopsOf(existing?.breakdown)
    const from = stops[item.id] ?? null
    if (sameValues(from, v.values)) return { ok: true, id: count.id }
    if (!sameValues(from, v.was)) return { ok: false, error: COUNT_MOVED }
    stops[item.id] = v.values

    const shelf = await shelfOf(tx, { accountId: scope.accountId, canonicalIngredientId: item.canonicalIngredientId, recipeUnit: unit, stops })
    // A sent count is never quietly re-added without a stop it was sent with.
    if (Object.keys(stops).some((id) => !shelf.kept[id])) return { ok: false, error: CHANGE_SETUP }

    const change: CountChange = {
      at: now.toISOString(),
      by: by.name,
      ...(by.crewMemberId ? { crewMemberId: by.crewMemberId } : by.userId ? { userId: by.userId } : {}),
      why: v.why,
      item: item.id,
      from,
      to: v.values,
      qtyFrom: existing?.qtyInRecipeUnit ?? 0,
      qtyTo: shelf.total,
    }
    const data = {
      qtyInRecipeUnit: shelf.total,
      nativeQty: shelf.total,
      nativeUnit: shelf.partial ? UNCONVERTED_UNIT : unit,
      note: shelf.note,
      breakdown: { ...shelf.kept, [CHANGE_KEY]: { log: [...readChanges(existing?.breakdown), change] } } as unknown as Prisma.InputJsonValue,
    }
    await tx.stockCountLine.upsert({
      where: lineKey,
      create: { stockCountId: count.id, canonicalIngredientId: item.canonicalIngredientId, ...data, estimatedQtyAtCount: null },
      update: data,
    })
    return { ok: true, id: count.id }
  })
}

export type FinishOutcome = "ok" | "closed" | "week"

/**
 * The finish itself, inside the caller's transaction. Every path that turns a
 * count COMPLETED comes through here, so the week's rule has one place:
 *
 * - it holds the store's lock, so two counts for one store cannot both finish;
 * - under the lock it looks once more for a count already finished this week;
 * - the flip is guarded on IN_PROGRESS and stamps `countedAt` with now, the
 *   moment the week is judged by, whenever the count was opened;
 * - any other count still open for the store is dropped, so nothing saves
 *   into it and next week does not resume it.
 */
export async function finishCountInTx(
  tx: Prisma.TransactionClient,
  input: { countId: string; storeId: string; accountId: string },
  now = new Date(),
): Promise<FinishOutcome> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`stock-count:${input.storeId}`}))`
  if (await countDoneThisWeek({ accountId: input.accountId, storeId: input.storeId }, tx, now)) return "week"
  const done = await tx.stockCount.updateMany({
    where: { id: input.countId, storeId: input.storeId, status: "IN_PROGRESS" },
    data: { status: "COMPLETED", completedAt: now, countedAt: now },
  })
  if (done.count === 0) return "closed"
  await tx.stockCount.updateMany({
    where: { storeId: input.storeId, status: "IN_PROGRESS", id: { not: input.countId } },
    data: { status: "ABANDONED" },
  })
  return "ok"
}

/** Closes the count. This is what makes it the starting point for next week. */
export async function closeCount(scope: CountScope, countId: string): Promise<CountResult> {
  const owner = scope
    const count = await prisma.stockCount.findFirst({
      where: countWhere(countId, scope),
      select: { id: true, storeId: true, status: true, _count: { select: { lines: true } } },
    })
    if (!count) return { ok: false, error: "That inventory isn't on your account" }
    if (count.status !== "IN_PROGRESS") return { ok: false, error: COUNT_CLOSED }
    // A second count left open from before the rule cannot become a second
    // finished count for the same week.
    if (await countDoneThisWeek({ accountId: scope.accountId, storeId: count.storeId })) return { ok: false, error: WEEK_DONE }
    if (count._count.lines === 0) return { ok: false, error: "Enter at least one item first" }
    // Calibration reads the previous COMPLETED count, so its reads run while
    // this one is still IN_PROGRESS. Its writes and the status flip then
    // commit together, flip first and guarded on status: a double tap, or a
    // retry after a crash, finishes nothing twice and calibrates nothing twice.
    // Same shape as `completeStockCount`.
    let outcome: FinishOutcome = "closed"
    await applyCalibrationUpdatesForCount(count.id, owner.accountId, async (tx) => {
      outcome = await finishCountInTx(tx, { countId: count.id, storeId: count.storeId, accountId: scope.accountId })
      return outcome === "ok"
    })
    if ((outcome as FinishOutcome) === "week") return { ok: false, error: WEEK_DONE }
    if ((outcome as FinishOutcome) !== "ok") return { ok: false, error: COUNT_CLOSED }
  return { ok: true, id: count.id }
}
