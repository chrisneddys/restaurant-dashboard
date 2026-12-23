"use server"

import { revalidatePath } from "next/cache"
import { z } from "zod"
import type { Prisma } from "@/generated/prisma/client"
import { hasOwnerAccess } from "@/lib/auth"
import { requireOwnerStore, getSession } from "@/lib/auth-scope"
import { prisma } from "@/lib/prisma"
import {
  COUNT_AREAS,
  WASTE_REASONS,
  packLayers,
  guessArea,
  normalizeArea,
  storedAreasFor,
  layersFor,
  resolveLayers,
} from "@/lib/counter/count-layers"
import { packCopies, siblingLayers } from "@/lib/counter/pack-copies"
import { savePack } from "@/lib/inventory/pack-save"
import { WEEK_DONE, changeSentCount, closeCount, fileCount, moveFinishedCount, moveNeighbours, openCount, saveCountStop } from "@/lib/inventory/count-core"
import { countWeekFrom, isWeekStartDay, moveCandidates, moveSpan, type CountWeekPick, type CountWeekView } from "@/lib/inventory/count-week"
import { dayLabel } from "@/lib/checks/time"
import { loadCrewCount, type CrewCountView } from "@/lib/checks/count"
import { OWNER_SIGNED_OUT } from "@/lib/inventory/count-closed"
import { THROWN_OUT_REASON_IDS, type AdjustmentReason } from "@/lib/counter/waste-reasons"
import { REFUSALS } from "@/lib/inventory/count-refusals"

/**
 * The owner's write path for the weekly count, the waste log and the count
 * setup. Every action checks the session, owner access and the account: a
 * store goes through `requireOwnerStore`, everything else is matched on
 * `accountId`, the tenancy boundary.
 */

export type ActionResult = { ok: true; message?: string; id?: string } | { ok: false; error: string }

const DAY_MS = 86_400_000

async function requireOwner(): Promise<{ id: string; accountId: string; name: string }> {
  const session = await getSession()
  if (!session?.user) throw new Error("Unauthorized")
  if (!hasOwnerAccess(session.user.role)) throw new Error("Forbidden")
  return { id: session.user.id, accountId: session.user.accountId, name: session.user.name?.trim() || "Owner" }
}

function fail(err: unknown): ActionResult {
  if (err instanceof z.ZodError) return { ok: false, error: err.issues[0]?.message ?? "Check the form" }
  if (err instanceof Error && ["Unauthorized", "Forbidden", "Store not found"].includes(err.message)) {
    return { ok: false, error: err.message === "Store not found" ? REFUSALS.storeGone : OWNER_SIGNED_OUT }
  }
  console.error("[count action]", err)
  return { ok: false, error: REFUSALS.saveFailed }
}

/**
 * The whole count section, desk and phone, on purpose. Checked per call
 * (2026-11-20) for one that touches a single page, and none does: the count
 * list feeds Walk, Setup, Shelf (and the section home) and the item page; the
 * open count is read by Walk and Shelf; waste feeds Waste, Shelf and the
 * on-hand every page draws; the draft switch moves Order, Shelf and the
 * switcher. A one-line count save (`saveCountItem`) revalidates nothing — the
 * walk keeps its own state — and `finishCount` makes the section re-read.
 * Revalidating more paths costs no render: the action's response renders the
 * current page once either way.
 */
function revalidateCount() {
  revalidatePath("/dashboard/count", "layout")
  revalidatePath("/m/count", "layout")
}

// ---------------------------------------------------------------------------
// The count
// ---------------------------------------------------------------------------

const WeekPick = z.enum(["previous", "current"]).nullish()

/**
 * Opens the week's count for a store, or picks up the one already open.
 * `week` is the counter's pick from the banner at the start of the walk
 * ("No, this is for this week"); left out, the rule decides
 * (`countTargetWeek`).
 */
export async function startCount(storeId: string, week?: CountWeekPick | null): Promise<ActionResult> {
  try {
    const store = await requireOwnerStore(storeId)
    const owner = await requireOwner()
    const r = await openCount({ storeId: store.id, accountId: owner.accountId, userId: owner.id, choice: WeekPick.parse(week) ?? null })
    if ("weekDone" in r) return { ok: false, error: WEEK_DONE }
    if (r.created) revalidateCount()
    return { ok: true, id: r.id }
  } catch (err) {
    return fail(err)
  }
}

const CountValues = z.array(z.number().min(0, "A number can't be negative").max(1_000_000)).max(4)
const SaveItemInput = z.object({
  countId: z.string().min(1),
  countItemId: z.string().min(1),
  /** null takes the item back to "not counted" (Undo). */
  values: CountValues.nullable(),
  /** What the screen believes is saved; with it the save only lands on that, once (`saveCountStop`). */
  was: CountValues.nullable().optional(),
  /** Names one tap, so the same request arriving twice is applied once. */
  requestId: z.string().min(8).max(64).optional(),
  /** This phone's earlier requests for this item that got no answer: a number one of them left is its own (`saveCountStop`). */
  unanswered: z.array(z.string().min(8).max(64)).max(8).optional(),
})

/** Saves one stop of the walk (`saveCountStop` in `count-core.ts`). */
export async function saveCountItem(input: z.input<typeof SaveItemInput>): Promise<ActionResult> {
  try {
    const owner = await requireOwner()
    return await saveCountStop({ accountId: owner.accountId }, SaveItemInput.parse(input))
  } catch (err) {
    return fail(err)
  }
}

const ChangeItemInput = z.object({
  countId: z.string().min(1),
  countItemId: z.string().min(1),
  values: CountValues,
  was: CountValues.nullable(),
  why: z.enum(["more", "wrong"]),
  requestId: z.string().min(8).max(64).optional(),
  /** This phone's earlier requests for this item that got no answer: a number one of them left is its own (`saveCountStop`). */
  unanswered: z.array(z.string().min(8).max(64)).max(8).optional(),
})

/**
 * Changes one item on this week's count after it was sent
 * (`changeSentCount` in `count-core.ts`): allowed until the count's week
 * turns over, recorded with who, when, why and the before and after. The
 * finished count feeds on-hand everywhere, so the section re-reads.
 */
export async function changeCountItem(input: z.input<typeof ChangeItemInput>): Promise<ActionResult> {
  try {
    const owner = await requireOwner()
    const r = await changeSentCount({ accountId: owner.accountId }, { name: owner.name, userId: owner.id }, ChangeItemInput.parse(input))
    if (r.ok) revalidateCount()
    return r
  } catch (err) {
    return fail(err)
  }
}

/** Closes the count. This is what makes it the starting point for next week. */
export async function finishCount(countId: string): Promise<ActionResult> {
  try {
    const owner = await requireOwner()
    const r = await closeCount({ accountId: owner.accountId }, countId)
    if (r.ok) revalidateCount()
    return r
  } catch (err) {
    return fail(err)
  }
}

/**
 * Files the open count to the week just ended or to this week: the banner's
 * "No, this is for this week" and back (`fileCount`). Answers the week the
 * count is now for, which is the rule's when there is no choice to make.
 * Nothing re-reads: the walk keeps its own state, as with a save.
 */
export async function setCountWeek(
  countId: string,
  week: CountWeekPick,
): Promise<{ ok: true; week: CountWeekView } | { ok: false; error: string }> {
  try {
    const owner = await requireOwner()
    const pick = z.enum(["previous", "current"]).parse(week)
    const r = await fileCount({ accountId: owner.accountId }, z.string().min(1).parse(countId), pick)
    return r.ok ? { ok: true, week: r.week } : r
  } catch (err) {
    const r = fail(err)
    return { ok: false, error: r.ok ? "" : r.error }
  }
}

/** A week a finished count can be moved to, for `MoveCountButton`. */
export type MoveWeek = { startDay: string; endDay: string; label: string }

const MoveInput = z.object({
  countId: z.string().min(1),
  weekStartDay: z.string().refine(isWeekStartDay, "Pick a week"),
})

/**
 * Moves a finished count to another week (owners only): a late count filed
 * by the clock to the week after the one it counted, or the reverse. Refused
 * when the store already has a finished count in that week or the week has
 * not begun (`moveFinishedCount`). Its `countedAt` becomes its real finish if
 * that is in the week, else one minute before the week ends; quantities are
 * not touched. One revalidate: the count section, desk and phone.
 */
export async function moveCountToWeek(countId: string, weekStartDay: string): Promise<ActionResult> {
  try {
    const owner = await requireOwner()
    const v = MoveInput.parse({ countId, weekStartDay })
    const week = countWeekFrom(v.weekStartDay)
    const r = await moveFinishedCount({ accountId: owner.accountId }, v.countId, week)
    if (!r.ok) return r
    if (r.changed) revalidateCount()
    return { ok: true, id: r.id, message: `Moved to the week ending ${dayLabel(week.endDay)}` }
  } catch (err) {
    return fail(err)
  }
}

/**
 * The weeks a finished count can be moved to: this week and the three before
 * it that have no finished count at that store and that the move rule allows
 * (`moveCandidates` over `moveTarget`, the rule `moveFinishedCount` checks
 * again under the store's lock), so the dialog never offers a week the
 * server would refuse. Through the account. For a `MoveCountButton` not
 * handed its weeks.
 */
export async function loadMoveWeeks(countId: string): Promise<{ ok: true; weeks: MoveWeek[] } | { ok: false; error: string }> {
  try {
    const owner = await requireOwner()
    const count = await prisma.stockCount.findFirst({
      where: { id: z.string().min(1).parse(countId), store: { accountId: owner.accountId }, status: "COMPLETED" },
      select: { id: true, storeId: true, countedAt: true, completedAt: true },
    })
    if (!count) return { ok: false, error: REFUSALS.notYours }
    return { ok: true, weeks: await moveWeeksFor(owner.accountId, count) }
  } catch (err) {
    const r = fail(err)
    return { ok: false, error: r.ok ? "" : r.error }
  }
}

/**
 * The candidate weeks for one finished count, newest first. Three reads side
 * by side: the store's finished counts over those four weeks, and the counts
 * just before and after this one (`moveNeighbours`).
 */
async function moveWeeksFor(
  accountId: string,
  count: { id: string; storeId: string; countedAt: Date; completedAt: Date | null },
  now = new Date(),
): Promise<MoveWeek[]> {
  const span = moveSpan(now)
  const [taken, near] = await Promise.all([
    prisma.stockCount.findMany({
      where: { storeId: count.storeId, store: { accountId }, status: "COMPLETED", countedAt: { gte: span[span.length - 1].start, lt: span[0].end } },
      select: { countedAt: true },
    }),
    moveNeighbours(prisma, { accountId }, { id: count.id, storeId: count.storeId, realAt: count.completedAt ?? count.countedAt }),
  ])
  return moveCandidates(now, taken.map((t) => t.countedAt), { completedAt: count.completedAt, ...near }).map((w) => ({
    startDay: w.startDay,
    endDay: w.endDay,
    label: dayLabel(w.endDay),
  }))
}

/**
 * What is saved on a store's open count, for the owner's count screens to
 * re-read when they come back to the list (someone else may be counting the
 * same store with a PIN).
 */
export async function loadCountView(storeId: string): Promise<{ ok: true; view: CrewCountView } | { ok: false; error: string }> {
  try {
    const store = await requireOwnerStore(storeId)
    const owner = await requireOwner()
    return { ok: true, view: await loadCrewCount({ id: store.id, name: store.name, accountId: owner.accountId }) }
  } catch (err) {
    const r = fail(err)
    return { ok: false, error: r.ok ? "" : r.error }
  }
}

// ---------------------------------------------------------------------------
// Waste
// ---------------------------------------------------------------------------

const WasteInput = z.object({
  storeId: z.string().min(1),
  ingredientId: z.string().min(1),
  /** In the ingredient's recipe unit. */
  qty: z.number().positive("How much was thrown out?").max(100_000),
  reason: z.enum(WASTE_REASONS.map((r) => r.id) as [string, ...string[]], { message: "Pick a reason" }),
  note: z.string().trim().max(200).optional(),
})

export async function logWaste(input: z.input<typeof WasteInput>): Promise<ActionResult> {
  try {
    const v = WasteInput.parse(input)
    const store = await requireOwnerStore(v.storeId)
    const owner = await requireOwner()
    const ing = await prisma.canonicalIngredient.findFirst({
      where: { id: v.ingredientId, accountId: owner.accountId },
      select: { id: true },
    })
    if (!ing) return { ok: false, error: "That item isn't on your account" }
    const created = await prisma.inventoryAdjustment.create({
      data: {
        storeId: store.id,
        canonicalIngredientId: ing.id,
        qty: v.qty,
        reason: v.reason as AdjustmentReason,
        note: v.note || null,
        occurredAt: new Date(),
        createdByUserId: owner.id,
      },
      select: { id: true },
    })
    revalidateCount()
    return { ok: true, id: created.id, message: "Saved" }
  } catch (err) {
    return fail(err)
  }
}

/**
 * Takes back a waste entry logged by mistake (last 7 days only). Any entry the
 * Waste tab lists can be taken back: everything thrown out, plus theft and
 * sent back, which its "What was logged" list shows beside them.
 */
const UNDOABLE_REASON_IDS: AdjustmentReason[] = [...THROWN_OUT_REASON_IDS, "THEFT", "SUPPLIER_RETURN"]

export async function deleteWaste(id: string): Promise<ActionResult> {
  try {
    const owner = await requireOwner()
    const row = await prisma.inventoryAdjustment.findFirst({
      where: { id, store: { accountId: owner.accountId }, reason: { in: UNDOABLE_REASON_IDS }, occurredAt: { gte: new Date(Date.now() - 7 * DAY_MS) } },
      select: { id: true },
    })
    if (!row) return { ok: false, error: "That entry can't be removed any more" }
    await prisma.inventoryAdjustment.delete({ where: { id: row.id } })
    revalidateCount()
    return { ok: true, message: "Removed" }
  } catch (err) {
    return fail(err)
  }
}

// ---------------------------------------------------------------------------
// Setup: what is on the count, where, and how it is counted
// ---------------------------------------------------------------------------

// Old ids ("walk_in") still arrive from a page loaded before the sections changed.
const AREA = z.preprocess(
  (v) => (typeof v === "string" ? normalizeArea(v) : v),
  z.enum(COUNT_AREAS.map((a) => a.id) as [string, ...string[]]),
)

async function nextSort(accountId: string, area: string): Promise<number> {
  const last = await prisma.countItem.findFirst({
    where: { accountId, area, active: true },
    orderBy: { sortOrder: "desc" },
    select: { sortOrder: true },
  })
  return (last?.sortOrder ?? 0) + 10
}

export async function addCountItem(input: { ingredientId: string; area: string }): Promise<ActionResult> {
  try {
    const owner = await requireOwner()
    const area = AREA.parse(input.area)
    const ing = await prisma.canonicalIngredient.findFirst({
      where: { id: input.ingredientId, accountId: owner.accountId },
      select: { id: true, name: true, recipeUnit: true, recipeUnitsPerCase: true, innerPacksPerCase: true },
    })
    if (!ing) return { ok: false, error: "That ingredient isn't on your account" }
    if (!ing.recipeUnit) return { ok: false, error: `${ing.name} needs a recipe unit first (Ingredients page)` }
    const sortOrder = await nextSort(owner.accountId, area)
    const row = await prisma.countItem.upsert({
      where: { accountId_canonicalIngredientId_area: { accountId: owner.accountId, canonicalIngredientId: ing.id, area } },
      create: { accountId: owner.accountId, canonicalIngredientId: ing.id, area, sortOrder, layers: packLayers({ recipeUnit: ing.recipeUnit, recipeUnitsPerCase: ing.recipeUnitsPerCase, innerPacksPerCase: ing.innerPacksPerCase }) as unknown as Prisma.InputJsonValue },
      update: { active: true, sortOrder },
      select: { id: true },
    })
    revalidateCount()
    return { ok: true, id: row.id, message: `${ing.name} added` }
  } catch (err) {
    return fail(err)
  }
}

const LayersInput = z.object({
  id: z.string().min(1),
  area: AREA,
  layers: z
    .array(z.object({ label: z.string().trim().min(1, "Every layer needs a name").max(40), qty: z.number(), of: z.string().trim().min(1).max(40), quarters: z.boolean().optional(), unsized: z.boolean().optional(), say: z.boolean().optional() }))
    .min(1)
    .max(4),
})

export async function saveCountItemSetup(input: z.input<typeof LayersInput>): Promise<ActionResult> {
  try {
    const owner = await requireOwner()
    const v = LayersInput.parse(input)
    const item = await prisma.countItem.findFirst({
      where: { id: v.id, accountId: owner.accountId },
      select: { id: true, area: true, layers: true, canonicalIngredientId: true, canonicalIngredient: { select: { recipeUnit: true, caseUnit: true, recipeUnitsPerCase: true, innerPacksPerCase: true } } },
    })
    if (!item) return { ok: false, error: "That item isn't on your inventory list" }
    const unit = item.canonicalIngredient.recipeUnit
    if (!unit) return { ok: false, error: "This ingredient has no recipe unit yet" }
    const r = resolveLayers(v.layers, unit)
    if (!r.ok) return { ok: false, error: r.error }
    const others = await prisma.countItem.findMany({
      where: { accountId: owner.accountId, canonicalIngredientId: item.canonicalIngredientId, id: { not: item.id } },
      select: { id: true, area: true, active: true, layers: true },
    })
    const clash = v.area === item.area ? undefined : others.find((o) => o.area === v.area)
    if (clash?.active) return { ok: false, error: "It's already on the list in that area" }

    // Sizes & list is the one place a size is set, so everything else that
    // keeps a copy (the same item in another area, orders, what came in, what
    // a bill's price means) follows it, in one transaction.
    const copies = packCopies({ before: layersFor(item.layers, unit), after: r.layers, recipeUnit: unit, ingredient: item.canonicalIngredient })
    const sort = v.area === item.area ? null : await nextSort(owner.accountId, v.area)
    const repriced = await savePack(owner.accountId, item.canonicalIngredientId, copies, [
      ...(clash ? [prisma.countItem.delete({ where: { id: clash.id } })] : []),
      ...others.flatMap((o) => {
        const layers = o === clash ? null : siblingLayers(layersFor(o.layers, unit), r.layers, unit)
        return layers ? [prisma.countItem.update({ where: { id: o.id }, data: { layers: layers as unknown as Prisma.InputJsonValue } })] : []
      }),
      prisma.countItem.update({
        where: { id: item.id },
        data: { layers: r.layers as unknown as Prisma.InputJsonValue, ...(sort === null ? {} : { area: v.area, sortOrder: sort }) },
      }),
    ])
    revalidateCount()
    return { ok: true, message: repriced ? "Saved. What it costs in recipes was worked out again." : "Saved. Prices, orders and inventory all use it." }
  } catch (err) {
    return fail(err)
  }
}

/** Moves an item one place up or down the walk within its area. */
export async function moveCountItem(input: { id: string; dir: "up" | "down" }): Promise<ActionResult> {
  try {
    const owner = await requireOwner()
    const item = await prisma.countItem.findFirst({
      where: { id: input.id, accountId: owner.accountId },
      select: { id: true, area: true },
    })
    if (!item) return { ok: false, error: "That item isn't on your inventory list" }
    const list = await prisma.countItem.findMany({
      where: { accountId: owner.accountId, area: { in: storedAreasFor(item.area) }, active: true },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      select: { id: true },
    })
    const i = list.findIndex((x) => x.id === item.id)
    const j = input.dir === "up" ? i - 1 : i + 1
    if (i < 0 || j < 0 || j >= list.length) return { ok: true }
    ;[list[i], list[j]] = [list[j], list[i]]
    await prisma.$transaction(list.map((x, k) => prisma.countItem.update({ where: { id: x.id }, data: { sortOrder: (k + 1) * 10 } })))
    revalidateCount()
    return { ok: true }
  } catch (err) {
    return fail(err)
  }
}

export async function removeCountItem(id: string): Promise<ActionResult> {
  try {
    const owner = await requireOwner()
    const res = await prisma.countItem.updateMany({ where: { id, accountId: owner.accountId }, data: { active: false } })
    if (res.count === 0) return { ok: false, error: "That item isn't on your inventory list" }
    revalidateCount()
    return { ok: true, message: "Taken off the inventory list" }
  } catch (err) {
    return fail(err)
  }
}

/**
 * First-time setup: puts the biggest spends of the last 60 days on the count,
 * each in the area its supplier category suggests, counted loose in its
 * recipe unit until the owner adds the case and pack layers.
 */
export async function addTopSpendItems(limit = 15): Promise<ActionResult> {
  try {
    const owner = await requireOwner()
    const since = new Date(Date.now() - 60 * DAY_MS)
    const spend = await prisma.invoiceLineItem.groupBy({
      by: ["canonicalIngredientId"],
      where: { canonicalIngredientId: { not: null }, invoice: { accountId: owner.accountId, invoiceDate: { gte: since } } },
      _sum: { extendedPrice: true },
      orderBy: { _sum: { extendedPrice: "desc" } },
      take: 60,
    })
    const ids = spend.flatMap((s) => (s.canonicalIngredientId ? [s.canonicalIngredientId] : []))
    const [ings, have] = await Promise.all([
      prisma.canonicalIngredient.findMany({
        where: { id: { in: ids }, accountId: owner.accountId, recipeUnit: { not: null }, recipeIngredients: { some: {} } },
        select: { id: true, recipeUnit: true, category: true, recipeUnitsPerCase: true, innerPacksPerCase: true },
      }),
      prisma.countItem.findMany({ where: { accountId: owner.accountId, active: true }, select: { canonicalIngredientId: true } }),
    ])
    const already = new Set(have.map((h) => h.canonicalIngredientId))
    const byId = new Map(ings.map((i) => [i.id, i]))
    const pick = ids.flatMap((id) => (byId.has(id) && !already.has(id) ? [byId.get(id)!] : [])).slice(0, Math.max(0, limit - already.size))
    if (pick.length === 0) return { ok: true, message: "Nothing new to add" }
    let order = 10
    for (const ing of pick) {
      const area = guessArea(ing.category)
      await prisma.countItem.upsert({
        where: { accountId_canonicalIngredientId_area: { accountId: owner.accountId, canonicalIngredientId: ing.id, area } },
        create: { accountId: owner.accountId, canonicalIngredientId: ing.id, area, sortOrder: order, layers: packLayers({ recipeUnit: ing.recipeUnit!, recipeUnitsPerCase: ing.recipeUnitsPerCase, innerPacksPerCase: ing.innerPacksPerCase }) as unknown as Prisma.InputJsonValue },
        update: { active: true },
      })
      order += 10
    }
    revalidateCount()
    return { ok: true, message: `Added ${pick.length} items` }
  } catch (err) {
    return fail(err)
  }
}

