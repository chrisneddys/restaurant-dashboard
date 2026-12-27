import type { Prisma } from "@/generated/prisma/client"
import { prisma } from "@/lib/prisma"
import { applyCalibrationUpdatesForCount } from "@/lib/inventory/calibration-update"
import {
  loadStoreInventoryContext,
  runningOnHandFromContext,
} from "@/lib/inventory/store-inventory-context"
import { UNCONVERTED_UNIT } from "@/lib/inventory/anchor-line"
import { COUNT_CLOSED, COUNT_MOVED } from "@/lib/inventory/count-closed"
import {
  WEEK_DONE,
  countDay,
  countTargetWeek,
  countWeekEnd,
  countWeekStart,
  countWeekView,
  filedWeekOf,
  inLateWindow,
  countWeekOf,
  filedStamp,
  isFiledStamp,
  lateWindowEnd,
  moveTarget,
  type MoveFacts,
  type CountTarget,
  type CountWeekPick,
  type CountWeekView,
} from "@/lib/inventory/count-week"
import { APPLIED_KEY, CHANGE_CLOSED, CHANGE_KEY, CHANGE_NOT_SENT, CHANGE_SETUP, capChanges, appliedAfter, appliedTo, readChanges, type ChangeWhy, type CountChange } from "@/lib/inventory/count-changes"
import { dayLabel } from "@/lib/checks/time"
import { describeShelf, layersFor, shelfTotal, unconverted, valuesFit } from "@/lib/counter/count-layers"
import { REFUSALS, noUnitText } from "@/lib/inventory/count-refusals"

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

type CountResult = { ok: true; id?: string } | { ok: false; error: string }

/** Counts left open this long are dropped rather than resumed. */
export const STALE_OPEN_DAYS = 7
const DAY_MS = 86_400_000

/** Whose count this is to reach. `storeId` narrows it to one store (crew). */
type CountScope = { accountId: string; storeId?: string }

const countWhere = (id: string, scope: CountScope) => ({
  id,
  store: { accountId: scope.accountId },
  ...(scope.storeId ? { storeId: scope.storeId } : {}),
})

type WeekCount = { id: string; at: Date; by: string | null }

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
      countedAt: { gte: countWeekStart(now), lt: countWeekEnd(now) },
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

/** The finished counts of the week just ended and of this week, for which week a count is for. */
export type WeekCounts = { previous: WeekCount | null; current: WeekCount | null }

/**
 * The store's finished count in this week and, while the week just ended may
 * still be counted (Mon 4:00 am to Wed 4:00 am, `inLateWindow`), in that one.
 * One query outside that window, two side by side inside it.
 */
export async function weekCounts(
  scope: { accountId: string; storeId: string },
  db: Pick<typeof prisma, "stockCount"> = prisma,
  now = new Date(),
): Promise<WeekCounts> {
  if (!inLateWindow(now)) return { previous: null, current: await countDoneThisWeek(scope, db, now) }
  const [previous, current] = await Promise.all([
    countDoneThisWeek(scope, db, new Date(countWeekStart(now).getTime() - 1)),
    countDoneThisWeek(scope, db, now),
  ])
  return { previous, current }
}

/**
 * Which week a count is for (`countTargetWeek`) and that week's finished
 * count, if it has one. `choice` is the counter's pick; `openCountedAt`, for
 * a count already open, is read as the pick it was filed with.
 */
export function weekTargetOf(
  weeks: WeekCounts,
  now: Date,
  pick: { choice?: CountWeekPick | null; openCountedAt?: Date | null } = {},
): { target: CountTarget; done: WeekCount | null; view: CountWeekView } {
  const choice = pick.openCountedAt ? filedWeekOf(pick.openCountedAt, now) : (pick.choice ?? null)
  const target = countTargetWeek(now, {
    previousWeekHasFinishedCount: Boolean(weeks.previous),
    currentWeekHasFinishedCount: Boolean(weeks.current),
    choice,
  })
  return { target, done: target.week === "previous" ? weeks.previous : weeks.current, view: countWeekView(target) }
}

/**
 * Who counted and which day, for "This week's count is in". The day is the
 * count week's own: a count finished at 1:30 am Monday reads Sunday, the
 * night it counted, the same way the week itself is cut.
 */
export function weekDoneView(done: WeekCount): { by: string | null; day: string; date: string } {
  const date = countDay(done.at)
  // `day` is the English label older screens show; `date` lets a screen say it in its own language.
  return { by: done.by, day: dayLabel(date), date }
}

/**
 * Opens the week's count for a store, or picks up the one already open.
 * The caller has already proved the store is theirs.
 *
 * Which week a new count is for is `countTargetWeek`'s: Monday and Tuesday,
 * with the week just ended never counted, that week, unless the counter said
 * "No, this is for this week" (`choice`). The count is created with that
 * week's `countedAt`. A count already open is joined as it is filed;
 * `fileCount` moves it.
 */
export async function openCount(input: {
  storeId: string
  accountId: string
  userId: string
  crewMemberId?: string
  choice?: CountWeekPick | null
}, now = new Date()): Promise<{ id: string; created: boolean } | { weekDone: true }> {
  const scope = { accountId: input.accountId, storeId: input.storeId }
  // One count a week: with the week this count would be for already in, nothing opens or resumes.
  if (weekTargetOf(await weekCounts(scope, prisma, now), now, { choice: input.choice }).done) return { weekDone: true }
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
    const { target, done } = weekTargetOf(await weekCounts(scope, tx, now), now, { choice: input.choice })
    if (done) return { weekDone: true as const }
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
        // The week before's filing stamp for a late count; now otherwise.
        countedAt: target.countedAt,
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
type StopRow = { id: string; layers: unknown }

/**
 * One ingredient's line from its stops. Pure. The same ingredient can be
 * counted at two stops (beef in the walk-in, pressed patties on the line), so
 * the line's total is every stop's shelf added together, each through its own
 * layers. `rows` are the ingredient's stops as they are set up now; a stop
 * removed in setup, or whose layers changed since it was counted, drops out:
 * its old numbers would add to the wrong total.
 */
function addShelf(rows: StopRow[], recipeUnit: string, stops: Record<string, number[]>): Shelf {
  const kept: Record<string, number[]> = {}
  let total = 0
  const notes: string[] = []
  let partial = false
  for (const s of rows) {
    const vals = stops[s.id]
    if (!vals) continue
    const layers = layersFor(s.layers, recipeUnit)
    if (!valuesFit(layers, vals)) continue
    kept[s.id] = vals
    total += shelfTotal(layers, vals)
    const left = unconverted(layers, vals)
    if (left) partial = true
    notes.push(describeShelf(layers, vals) + (left ? ` (${left} not in the total: no size set)` : ""))
  }
  return { kept, total, partial, note: notes.join("; ").slice(0, 500) }
}

/** `kept`, plus the reserved keys a line carries beside its stops, each only when it holds something. */
function breakdownOf(kept: Record<string, number[]>, applied: Record<string, string>, log?: CountChange[]): Prisma.InputJsonValue {
  return {
    ...kept,
    ...(Object.keys(applied).length ? { [APPLIED_KEY]: { by: applied } } : {}),
    ...(log?.length ? { [CHANGE_KEY]: { log } } : {}),
  } as unknown as Prisma.InputJsonValue
}

/**
 * After a box gets its size (Items & sizes), works out again the inventories
 * already saved in that box (#459). Such a line is kept as typed with a total
 * that is short by the box, and the page tells the owner "add the size once
 * and this line fills in".
 *
 * Only lines still short, only when every number on them now has a size, and
 * from the numbers as typed. `updatedAt` stays: it says when the crew counted.
 * A line somebody saves in the same moment is left to that save.
 */
export async function fillUnsizedLines(accountId: string, ingredientId: string): Promise<number> {
  const [ing, lines] = await Promise.all([
    prisma.canonicalIngredient.findFirst({
      where: { id: ingredientId, accountId },
      select: { recipeUnit: true, countItems: { where: { accountId, active: true }, select: { id: true, layers: true } } },
    }),
    prisma.stockCountLine.findMany({
      where: { canonicalIngredientId: ingredientId, nativeUnit: UNCONVERTED_UNIT, stockCount: { store: { accountId } } },
      select: { id: true, breakdown: true, updatedAt: true },
    }),
  ])
  const unit = ing?.recipeUnit
  if (!ing || !unit || lines.length === 0) return 0
  const writes = lines.flatMap((l) => {
    const stops = stopsOf(l.breakdown)
    const shelf = addShelf(ing.countItems, unit, stops)
    if (shelf.partial || Object.keys(stops).length === 0 || Object.keys(stops).some((id) => !shelf.kept[id])) return []
    return [
      prisma.stockCountLine.updateMany({
        where: { id: l.id, nativeUnit: UNCONVERTED_UNIT, updatedAt: l.updatedAt },
        data: { qtyInRecipeUnit: shelf.total, nativeQty: shelf.total, nativeUnit: unit, note: shelf.note, updatedAt: l.updatedAt },
      }),
    ]
  })
  if (writes.length === 0) return 0
  return (await prisma.$transaction(writes)).reduce((n, r) => n + r.count, 0)
}

/** The item being saved, with every stop of its ingredient as set up now: one query. */
const itemSelect = (accountId: string) => ({
  id: true,
  canonicalIngredientId: true,
  canonicalIngredient: {
    select: {
      name: true, recipeUnit: true, caseUnit: true, recipeUnitsPerCase: true, innerPackUnit: true, innerPacksPerCase: true,
      countItems: { where: { accountId, active: true }, select: { id: true, layers: true } },
    },
  },
})

const lockStore = (tx: Prisma.TransactionClient, storeId: string) =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`stock-count:${storeId}`}))`

/**
 * Saves one stop of the walk; the line's total is every stop of that
 * ingredient added together (`addShelf`).
 *
 * `values: null` takes the stop back to "not counted" (Undo of a first
 * count): the stop leaves the line, and a line with no stops left is removed.
 *
 * `was` is what the phone believes is saved for this stop (null for "not
 * counted"). With it the save lands only on that: if the stop holds anything
 * else, someone else saved in between and nothing is written (`COUNT_MOVED`),
 * even when what it holds happens to equal `values`. `requestId` names one
 * tap; a request whose id is the one that last wrote this stop was applied
 * before and is answered ok without writing, so a double tap or a retry of
 * "I found more" adds once. The line remembers, for each stop, only the id of
 * that stop's latest write, and a write without one clears it: an id from
 * before the numbers moved on would answer ok to a later request and write
 * nothing. It is per stop, not per line, because two stops of one ingredient
 * share a line (`count-changes.ts`). Without `was` the save replaces whatever
 * is there, as it always has.
 *
 * `unanswered` are the ids of this phone's earlier requests for this stop
 * that got no answer (the signal dropped). When the request that last wrote
 * the stop is one of them, the number there is that phone's own: it saved 3,
 * never heard back, and is now saving 4 over what it still believes is
 * `was`. That lands instead of being refused as "someone else changed this".
 * Anyone else's write since replaces or clears the stop's id, so their number
 * is still never overwritten.
 *
 * THE WRITE IS ONE TRANSACTION UNDER THE STORE'S LOCK (`stock-count:<store>`,
 * the key `openCount` and `finishCountInTx` take). Read, compare and write
 * used to be three separate statements: two phones adding to the same number
 * both passed the compare, two stops of one ingredient each rebuilt the line
 * without the other, and an Undo could delete a line from a count sent a
 * moment before. Under the lock the count's status and the line are read
 * again and everything is decided from that read.
 *
 * QUERIES: two before the lock, in parallel (the count with this
 * ingredient's line, the item with its ingredient's stops), then the lock,
 * one read and one write. Five, as before the lock existed. The store
 * inventory context (the expensive one, first save of an ingredient only) is
 * loaded before the lock is taken, never while it is held.
 */
export async function saveCountStop(
  scope: CountScope,
  v: { countId: string; countItemId: string; values: number[] | null; was?: number[] | null; requestId?: string; unanswered?: string[] },
): Promise<CountResult> {
  const owner = scope
  const lineSelect = { breakdown: true, estimatedQtyAtCount: true } as const
  const [count, item] = await Promise.all([
    prisma.stockCount.findFirst({
      where: countWhere(v.countId, scope),
      select: {
        id: true, storeId: true, status: true, startedAt: true,
        lines: { where: { canonicalIngredient: { countItems: { some: { id: v.countItemId } } } }, select: lineSelect },
      },
    }),
    prisma.countItem.findFirst({ where: { id: v.countItemId, accountId: owner.accountId }, select: itemSelect(owner.accountId) }),
  ])
  if (!count) return { ok: false, error: REFUSALS.notYours }
  if (count.status !== "IN_PROGRESS") return { ok: false, error: COUNT_CLOSED }
  if (!item) return { ok: false, error: REFUSALS.itemGone }
  const ing = item.canonicalIngredient
  const unit = ing.recipeUnit
  if (!unit) return { ok: false, error: noUnitText(ing.name) }
  const rows: StopRow[] = ing.countItems ?? []

  /** The line as it would be saved over `line`. */
  const plan = (line: { breakdown: unknown } | null | undefined) => {
    const stops = stopsOf(line?.breakdown)
    const held = stops[item.id] ?? null
    if (v.values) stops[item.id] = v.values
    else delete stops[item.id]
    return { held, shelf: addShelf(rows, unit, stops) }
  }

  // The model's expectation, only once a finished count anchors it — before
  // that it integrates from the first invoice and teaches the model nothing.
  // A total missing its trays or chubs would teach the model a false
  // shortfall, so a partly converted count never anchors it. Worked out here,
  // from the line as it reads before the lock; the lock is not held for it.
  const seen = count.lines?.[0] ?? null
  let estimate: number | null = null
  if (v.values && seen?.estimatedQtyAtCount == null && !plan(seen).shelf.partial) {
    const ctx = await loadStoreInventoryContext({ storeId: count.storeId, accountId: owner.accountId, asOf: count.startedAt })
    const r = runningOnHandFromContext(ctx, { id: item.canonicalIngredientId, name: ing.name, recipeUnit: unit, caseUnit: ing.caseUnit, recipeUnitsPerCase: ing.recipeUnitsPerCase, innerPackUnit: ing.innerPackUnit, innerPacksPerCase: ing.innerPacksPerCase })
    if (r.baseAt && Number.isFinite(r.onHand)) estimate = r.onHand
  }

  const lineWhere = { stockCountId: count.id, canonicalIngredientId: item.canonicalIngredientId }
  return prisma.$transaction(async (tx): Promise<CountResult> => {
    await lockStore(tx, count.storeId)
    const locked = await tx.stockCount.findFirst({
      where: { id: count.id },
      select: { status: true, lines: { where: { canonicalIngredientId: item.canonicalIngredientId }, select: lineSelect } },
    })
    // Sent while this save waited for the lock.
    if (!locked || locked.status !== "IN_PROGRESS") return { ok: false, error: COUNT_CLOSED }
    const existing = locked.lines?.[0] ?? null
    const lastId = appliedTo(existing?.breakdown, item.id)
    const { held, shelf } = plan(existing)
    if (v.was !== undefined) {
      if (v.requestId && lastId === v.requestId) return { ok: true }
      // An Undo to "not entered" that finds it not entered: its first try
      // removed the line (and the id with it). What was asked for is so.
      if (v.values === null && held === null) return { ok: true }
      // What is there was put there by this phone's own request, the one it never got an answer to.
      const ownLast = lastId !== null && (v.unanswered ?? []).includes(lastId)
      if (!sameValues(held, v.was) && !ownLast) return { ok: false, error: COUNT_MOVED }
    }
    if (v.values && !shelf.kept[item.id]) return { ok: false, error: REFUSALS.setupChanged }
    // Back to "not counted", and no other stop of this ingredient is counted: the line goes.
    if (Object.keys(shelf.kept).length === 0) {
      await tx.stockCountLine.deleteMany({ where: lineWhere })
      return { ok: true }
    }
    const { partial } = shelf
    const data = {
      qtyInRecipeUnit: shelf.total,
      nativeQty: shelf.total,
      // A partly converted line is kept for the record but never anchors on-hand.
      nativeUnit: partial ? UNCONVERTED_UNIT : unit,
      note: shelf.note,
      breakdown: breakdownOf(shelf.kept, appliedAfter(existing?.breakdown, item.id, v.was !== undefined ? v.requestId : undefined, Object.keys(shelf.kept))),
    }
    await tx.stockCountLine.upsert({
      where: { stockCountId_canonicalIngredientId: lineWhere },
      create: { ...lineWhere, ...data, estimatedQtyAtCount: partial ? null : estimate },
      update: { ...data, ...(partial ? { estimatedQtyAtCount: null } : existing?.estimatedQtyAtCount == null && estimate !== null ? { estimatedQtyAtCount: estimate } : {}) },
    })
    return { ok: true }
  })
}

/**
 * Whether a count finished at `countedAt` can still be changed at `now`: only
 * while it is still that count's own week. Asked as the rule itself, the two
 * instants' week starts being the same, and not as "seven days of 24 hours
 * after the week began", which is an hour out in the two weeks a year the
 * clocks change.
 */
export function changeOpen(countedAt: Date, now: Date): boolean {
  return countWeekStart(now).getTime() === countWeekStart(countedAt).getTime()
}

/** Who is changing a sent count: an owner (`userId`) or a crew member with a count pass (`crewMemberId`). */
type ChangeBy = { name: string; userId?: string; crewMemberId?: string }

/**
 * Changes one item on a count that was already sent, until the count's week
 * turns over. The count stays the week's one finished count: nothing is
 * reopened and no new count is made. The caller has proved who is asking
 * (an owner, or a crew member holding a count pass for the count's store).
 *
 * The line is re-added from its stops exactly as a save adds it (`addShelf`),
 * and who, when, why and the before and after are appended to the line
 * (`count-changes.ts`). Like a save that names what it replaces, it lands
 * only on `was` (or on this phone's own unanswered request, `unanswered`),
 * and a request is known as "already applied" by its `requestId` alone: the same request arriving twice records one change, and
 * a change made over someone else's writes nothing, even an identical one.
 * It runs under the store's lock, and that the count is sent and still in
 * its own week is decided from what is read under the lock.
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
 *   `estimatedQtyAtCount` (what was expected then) is left as it was, with
 *   one exception shared with a save: a line the change leaves partly
 *   unsized loses it, because its total is short by the unsized boxes and
 *   the waste report (`waste-cluster-actions.ts`) would read the gap as
 *   waste. A line first counted by a change gets none.
 */
export async function changeSentCount(
  scope: CountScope,
  by: ChangeBy,
  v: { countId: string; countItemId: string; values: number[]; was: number[] | null; why: ChangeWhy; requestId?: string; unanswered?: string[] },
  /** For tests. Left out, "now" is read once the lock is held, so time spent waiting for it counts. */
  at?: Date,
): Promise<CountResult> {
  const [count, item] = await Promise.all([
    prisma.stockCount.findFirst({ where: countWhere(v.countId, scope), select: { id: true, storeId: true } }),
    prisma.countItem.findFirst({ where: { id: v.countItemId, accountId: scope.accountId, active: true }, select: itemSelect(scope.accountId) }),
  ])
  if (!count) return { ok: false, error: REFUSALS.notYours }
  if (!item) return { ok: false, error: REFUSALS.itemGone }
  const unit = item.canonicalIngredient.recipeUnit
  if (!unit) return { ok: false, error: noUnitText(item.canonicalIngredient.name) }
  const rows: StopRow[] = item.canonicalIngredient.countItems ?? []

  const lineWhere = { stockCountId: count.id, canonicalIngredientId: item.canonicalIngredientId }
  return prisma.$transaction(async (tx): Promise<CountResult> => {
    await lockStore(tx, count.storeId)
    const now = at ?? new Date()
    const locked = await tx.stockCount.findFirst({
      where: { id: count.id },
      select: {
        status: true, countedAt: true,
        lines: { where: { canonicalIngredientId: item.canonicalIngredientId }, select: { breakdown: true, qtyInRecipeUnit: true } },
      },
    })
    if (!locked || locked.status !== "COMPLETED") return { ok: false, error: CHANGE_NOT_SENT }
    if (!changeOpen(locked.countedAt, now)) return { ok: false, error: CHANGE_CLOSED }
    const existing = locked.lines?.[0] ?? null
    const lastId = appliedTo(existing?.breakdown, item.id)
    if (v.requestId && lastId === v.requestId) return { ok: true, id: count.id }
    const stops = stopsOf(existing?.breakdown)
    const from = stops[item.id] ?? null
    // As a save decides it: a number put there by this phone's own unanswered request is not someone else's.
    const ownLast = lastId !== null && (v.unanswered ?? []).includes(lastId)
    if (!sameValues(from, v.was) && !ownLast) return { ok: false, error: COUNT_MOVED }
    stops[item.id] = v.values

    const shelf = addShelf(rows, unit, stops)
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
      breakdown: breakdownOf(shelf.kept, appliedAfter(existing?.breakdown, item.id, v.requestId, Object.keys(shelf.kept)), capChanges([...readChanges(existing?.breakdown), change])),
    }
    await tx.stockCountLine.upsert({
      where: { stockCountId_canonicalIngredientId: lineWhere },
      create: { ...lineWhere, ...data, estimatedQtyAtCount: null },
      // A total short by its unsized boxes is not one to measure an expectation against.
      update: { ...data, ...(shelf.partial ? { estimatedQtyAtCount: null } : {}) },
    })
    return { ok: true, id: count.id }
  })
}

export type FinishOutcome = "ok" | "closed" | "week"

/** When a count was counted: its last saved item, never later than now. No items yet: now. */
async function countedAtOf(tx: Pick<Prisma.TransactionClient, "stockCountLine">, countId: string, now: Date): Promise<Date> {
  const last = await tx.stockCountLine.findFirst({
    where: { stockCountId: countId },
    orderBy: { updatedAt: "desc" },
    select: { updatedAt: true },
  })
  return last && last.updatedAt < now ? last.updatedAt : now
}

/**
 * The `countedAt` a finish stamps, from the count as read under the lock and
 * the time of its last saved item (`last`):
 *
 * - Filed to an earlier week (`countTargetWeek`: a late Monday count for the
 *   week that was never counted) keeps that week's stamp, but only while the
 *   last item was saved before that week's late window closed (Wed 4:00 am).
 *   A count filed Monday and finished the next week is that week's, by the
 *   time of its last item: the old stamp would file it to a week it missed.
 * - Started in the week before and finished after the turnover, inside the
 *   late window, with that week never counted at the store: that week's, by
 *   its filing stamp. Sunday night's count that ran past 4:00 am Monday is
 *   Sunday's week's, not a second count for this one.
 * - The same count after the counter said "No, this is for this week"
 *   (`fileCount` moved its `countedAt` past the turnover, which nothing else
 *   does): this week's, even when every item was saved on Sunday night.
 * - Otherwise the time of its last item.
 */
async function finishStamp(
  tx: Prisma.TransactionClient,
  input: { storeId: string; accountId: string },
  row: { countedAt: Date; startedAt: Date | null } | null,
  last: Date,
): Promise<Date> {
  if (row?.countedAt instanceof Date && isFiledStamp(row.countedAt)) {
    return last < lateWindowEnd(countWeekOf(row.countedAt)) ? row.countedAt : last
  }
  const started = row?.startedAt instanceof Date ? row.startedAt : null
  if (started && row?.countedAt instanceof Date && countWeekStart(row.countedAt) > countWeekStart(started)) {
    return last > row.countedAt ? last : row.countedAt
  }
  if (!started || !inLateWindow(last)) return last
  const previous = countWeekOf(new Date(countWeekStart(last).getTime() - 1))
  if (countWeekStart(started).getTime() !== previous.start.getTime()) return last
  if (await countDoneThisWeek({ accountId: input.accountId, storeId: input.storeId }, tx, previous.start)) return last
  return filedStamp(previous)
}

/**
 * The finish itself, inside the caller's transaction. Every path that turns a
 * count COMPLETED comes through here, so the week's rule has one place:
 *
 * - it holds the store's lock, so two counts for one store cannot both finish;
 * - `countedAt` is when the counting happened: the last item saved, not the
 *   moment it was sent, or the filing stamp of the week it is for
 *   (`finishStamp`, `count-week.ts`); `completedAt` is always now. A Sunday count sent on Wednesday is Sunday's week's
 *   count, and does not lock the week it was sent in (2026-12-13: last
 *   Sunday's counts, sent Wednesday, shut every store out of this Sunday's);
 * - under the lock it looks once more for a count already finished in that week;
 * - the flip is guarded on IN_PROGRESS;
 * - any other count still open for the store is dropped, so nothing saves
 *   into it and next week does not resume it.
 */
export async function finishCountInTx(
  tx: Prisma.TransactionClient,
  input: { countId: string; storeId: string; accountId: string },
  now = new Date(),
): Promise<FinishOutcome> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`stock-count:${input.storeId}`}))`
  // Read under the lock, so a switch of week (`fileCount`) cannot land between this and the flip.
  const row = await tx.stockCount.findFirst({ where: { id: input.countId }, select: { countedAt: true, startedAt: true } })
  const last = await countedAtOf(tx, input.countId, now)
  const counted = await finishStamp(tx, input, row, last)
  if (await countDoneThisWeek({ accountId: input.accountId, storeId: input.storeId }, tx, counted)) return "week"
  const done = await tx.stockCount.updateMany({
    where: { id: input.countId, storeId: input.storeId, status: "IN_PROGRESS" },
    data: { status: "COMPLETED", completedAt: now, countedAt: counted },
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
      select: { id: true, storeId: true, status: true, countedAt: true, _count: { select: { lines: true } } },
    })
    if (!count) return { ok: false, error: REFUSALS.notYours }
    if (count.status !== "IN_PROGRESS") return { ok: false, error: COUNT_CLOSED }
    // A second count left open from before the rule cannot become a second
    // finished count for the same week: the week it is filed to.
    const filedAt = count.countedAt instanceof Date && isFiledStamp(count.countedAt) ? count.countedAt : new Date()
    if (await countDoneThisWeek({ accountId: scope.accountId, storeId: count.storeId }, prisma, filedAt)) return { ok: false, error: WEEK_DONE }
    if (count._count.lines === 0) return { ok: false, error: REFUSALS.needOne }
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

/**
 * Files an open count to the week just ended or to this week: the counter's
 * "No, this is for this week" (and back). Only while there is a choice
 * (`countTargetWeek`); otherwise the count stays where the rule puts it, and
 * the answer says which week that is. Under the store's lock, like every
 * other write to a count, so it cannot cross a finish.
 */
export async function fileCount(
  scope: CountScope,
  countId: string,
  choice: CountWeekPick,
  now = new Date(),
): Promise<{ ok: true; id: string; week: CountWeekView } | { ok: false; error: string }> {
  const count = await prisma.stockCount.findFirst({ where: countWhere(countId, scope), select: { id: true, storeId: true, status: true } })
  if (!count) return { ok: false, error: REFUSALS.notYours }
  if (count.status !== "IN_PROGRESS") return { ok: false, error: COUNT_CLOSED }
  return prisma.$transaction(async (tx) => {
    await lockStore(tx, count.storeId)
    const { target, done, view } = weekTargetOf(await weekCounts({ accountId: scope.accountId, storeId: count.storeId }, tx, now), now, { choice })
    if (done) return { ok: false as const, error: WEEK_DONE }
    const r = await tx.stockCount.updateMany({ where: { id: count.id, status: "IN_PROGRESS" }, data: { countedAt: target.countedAt } })
    if (r.count === 0) return { ok: false as const, error: COUNT_CLOSED }
    return { ok: true as const, id: count.id, week: view }
  })
}

/** What an owner is told when the week a count is moved to already has one. */
export const MOVE_WEEK_TAKEN = "That week already has an inventory for this store"
/** What an owner is told when the week a count is moved to has not begun. */
export const MOVE_WEEK_FUTURE = "That week hasn't started yet"
/** What an owner is told when the week is still running and the inventory was not done in it. */
export const MOVE_WEEK_NOT_OVER = "That week isn't over yet, and this inventory wasn't done in it"
/** What an owner is told when the move would put the inventory before an earlier one or after a later one. */
export const MOVE_OUT_OF_ORDER = "That week would put this inventory out of order with the ones before and after it"
/** What an owner is told when the count to move is not a finished one. */
export const MOVE_NOT_FINISHED = "Only a finished inventory can be moved to another week"

const MOVE_REFUSAL: Record<Extract<ReturnType<typeof moveTarget>, { ok: false }>["why"], string> = {
  future: MOVE_WEEK_FUTURE,
  "not-over": MOVE_WEEK_NOT_OVER,
  order: MOVE_OUT_OF_ORDER,
}

/**
 * The store's finished counts just before and just after one, by when they
 * were really sent (`completedAt`), as their `countedAt`: what a move must
 * stay between (`moveTarget`). Two reads, side by side, through the account.
 */
export async function moveNeighbours(
  db: Pick<typeof prisma, "stockCount">,
  scope: { accountId: string },
  count: { id: string; storeId: string; realAt: Date },
): Promise<Pick<MoveFacts, "before" | "after">> {
  const where = { storeId: count.storeId, store: { accountId: scope.accountId }, status: "COMPLETED" as const, id: { not: count.id } }
  const [before, after] = await Promise.all([
    db.stockCount.findFirst({ where: { ...where, completedAt: { lt: count.realAt } }, orderBy: { completedAt: "desc" }, select: { countedAt: true } }),
    db.stockCount.findFirst({ where: { ...where, completedAt: { gt: count.realAt } }, orderBy: { completedAt: "asc" }, select: { countedAt: true } }),
  ])
  return { before: before?.countedAt ?? null, after: after?.countedAt ?? null }
}

/**
 * Moves a finished count to another week (owner only; the caller has checked
 * that). `week` is that week (`countWeekFrom`). Refused when the store
 * already has a finished count there, or the move rule says no
 * (`moveTarget`): the week has not begun, it is still running and the count
 * was not finished in it (a filing stamp there would be in the future), or
 * the new `countedAt` would not stay strictly between the store's finished
 * counts just before and after this one by real time. The count's
 * `countedAt` becomes its real finish when that falls in the week, else one
 * minute before the week ends (`movedCountedAt`). Under the store's lock, so
 * two moves, or a move and a finish, cannot both land in one week, and the
 * neighbours are read under it.
 *
 * Nothing else is touched: the quantities stay as counted, and calibration
 * (which ran once, at the finish) is not run again.
 */
export async function moveFinishedCount(
  scope: { accountId: string },
  countId: string,
  week: { start: Date; end: Date },
  now = new Date(),
): Promise<{ ok: true; id: string; storeId: string; changed: boolean } | { ok: false; error: string }> {
  if (week.start > now) return { ok: false, error: MOVE_WEEK_FUTURE }
  const count = await prisma.stockCount.findFirst({
    where: countWhere(countId, scope),
    select: { id: true, storeId: true, status: true, countedAt: true, completedAt: true },
  })
  if (!count) return { ok: false, error: REFUSALS.notYours }
  if (count.status !== "COMPLETED") return { ok: false, error: MOVE_NOT_FINISHED }
  // When it was sent never changes once it is finished, so the neighbours by
  // that time are read under the lock alongside the rest, not after.
  const realAt = count.completedAt ?? count.countedAt
  return prisma.$transaction(async (tx) => {
    await lockStore(tx, count.storeId)
    const [self, other, near] = await Promise.all([
      tx.stockCount.findFirst({ where: { id: count.id, status: "COMPLETED" }, select: { countedAt: true, completedAt: true } }),
      tx.stockCount.findFirst({
        where: { storeId: count.storeId, store: { accountId: scope.accountId }, status: "COMPLETED", id: { not: count.id }, countedAt: { gte: week.start, lt: week.end } },
        select: { id: true },
      }),
      moveNeighbours(tx, scope, { id: count.id, storeId: count.storeId, realAt }),
    ])
    if (!self) return { ok: false as const, error: MOVE_NOT_FINISHED }
    if (other) return { ok: false as const, error: MOVE_WEEK_TAKEN }
    const target = moveTarget(week, { completedAt: self.completedAt, ...near }, now)
    if (!target.ok) return { ok: false as const, error: MOVE_REFUSAL[target.why] }
    const { countedAt } = target
    if (countedAt.getTime() === self.countedAt.getTime()) return { ok: true as const, id: count.id, storeId: count.storeId, changed: false }
    await tx.stockCount.update({ where: { id: count.id }, data: { countedAt } })
    return { ok: true as const, id: count.id, storeId: count.storeId, changed: true }
  })
}
