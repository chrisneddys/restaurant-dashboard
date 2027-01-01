import { AsyncLocalStorage } from "node:async_hooks"
import { getRedis } from "./redis"
import { addDaysLA, todayInLA } from "@/lib/dashboard-utils"

/**
 * Saved figures for past days.
 *
 * ## Why
 *
 * A range-scoped Counter read used to live in Redis for at most 300 s, and in
 * practice far less: the hourly Otter sync busts the broad `otter`/`dash` tags
 * and the current month's tag, so last week's labour or channel mix was thrown
 * away every hour even though nothing about last week had changed. With Neon
 * asleep most of the day, nearly every look at a past period paid for the
 * query again.
 *
 * ## How
 *
 * A range that ends before today (LA) is "closed". Its cache key carries a
 * version instead of tags, and the entry lives for `CLOSED_RANGE_TTL`. The
 * version is read from Redis before the figure is loaded and is made of:
 *
 * - one counter per LA day, `cache:dv:YYYY-MM-DD`, bumped by the dated syncs
 *   (hourly Otter, Harri, COGS sweep) for exactly the days they wrote;
 * - one global counter, `cache:closed-gen`, bumped by every other write to a
 *   model that feeds a figure (the Prisma extension in `@/lib/prisma`): a
 *   store setting, an invoice, a recipe, a manual Otter backfill.
 *
 * A changed version is a different key, so the old entry is simply never read
 * again. The hourly sync rewrites today and yesterday, so it moves only those
 * two days' versions and last week's saved figures survive it.
 *
 * Every bump happens AFTER its write, and every reader reads the version
 * BEFORE its data. So a reader that loaded rows from before a write saved them
 * under a version that the write's bump then retired. That ordering is the
 * whole correctness argument; keep it when changing anything here.
 *
 * Known limits, each bounded:
 * - Inside an interactive transaction the per-statement bump lands before
 *   COMMIT; the extension bumps again when the request finishes (`after`), so
 *   an old figure can be served only until the writing request ends.
 * - A scoped sync killed at its time limit never reaches its `finally` bump.
 *   The next run of the same cron rewrites and bumps the same days (hourly
 *   for Otter, 4-hourly for Harri and the COGS sweep), inside the TTL.
 * - A failed INCR is logged, not retried; the TTL caps it.
 *
 * The TTL is the backstop for writes the app never sees: a script run without
 * Upstash credentials, or SQL typed into Neon by hand.
 */

/** Six hours. The backstop, not the invalidation mechanism. */
export const CLOSED_RANGE_TTL = 6 * 60 * 60

/**
 * Prefix of the marker tag. `cached()` sees it, strips it, appends the
 * version to the key and uses `CLOSED_RANGE_TTL`. Never stored as a tag set.
 */
const CLOSED_RANGE_TAG = "__closed-range__:"

/** Ranges longer than this are not saved (one Redis key per day is read). */
const MAX_CLOSED_DAYS = 400

/** Day counters outlive every entry that could have read them. */
const DAY_VERSION_TTL = 14 * 24 * 60 * 60

const GEN_KEY = "cache:closed-gen"
const dayKey = (d: string) => `cache:dv:${d}`

/** `YYYY-MM-DD` from a `toQueryBounds`-style date (LA calendar day as UTC). */
const ymd = (d: Date) => d.toISOString().slice(0, 10)

/**
 * The Monday..Sunday span around `from`..`to`. The Harri syncs rewrite whole
 * ISO weeks (positions are pulled per week; the schedule replaces whole weeks),
 * so the days they retire must be the weeks, not just the window asked for.
 */
export function laIsoWeeksSpanning(from: string, to: string): string[] {
  const dow = (d: string) => (new Date(`${d.slice(0, 10)}T12:00:00Z`).getUTCDay() + 6) % 7
  const lo = addDaysLA(from.slice(0, 10), -dow(from))
  const hi = addDaysLA(to.slice(0, 10), 6 - dow(to))
  return laDatesBetween(lo, hi)
}

/** Every LA date from `from` to `to`, inclusive, as `YYYY-MM-DD`. */
export function laDatesBetween(from: string, to: string): string[] {
  const out: string[] = []
  let d = from.slice(0, 10)
  const end = to.slice(0, 10)
  for (let i = 0; d <= end && i <= MAX_CLOSED_DAYS; i++) {
    out.push(d)
    d = addDaysLA(d, 1)
  }
  return out
}

/**
 * Whether a range ending at `endDate` is closed: it ends before today in LA.
 * `endDate` follows the `toQueryBounds` convention, so its UTC slice is the
 * LA date, the same rule `rangeTtl` uses.
 */
export function isClosedRange(endDate: Date, today: string = todayInLA()): boolean {
  if (Number.isNaN(endDate.getTime())) return false
  return ymd(endDate) < today
}

/**
 * Prefix of the marker for an OPEN range read inside a versioned save (see
 * `runInVersionedSave`). `cached()` strips it and appends the range's version
 * to the key, and keeps the caller's TTL and its other tags. Never stored as a
 * tag set.
 */
export const OPEN_VERSIONED_TAG = "__open-versioned__:"

const versionedSave = new AsyncLocalStorage<true>()

/**
 * Run the loader of a version-keyed save (`adapters/saved-range-read.ts`).
 *
 * Why: such a save is retired by a version bump, not by a tag bust, and it is
 * kept for minutes. A tagged read nested inside it (`getItemDiscounts`, under
 * `otterRangeTags`) is retired by a tag bust or its 60 s TTL instead, and the
 * writers of its rows do not all bust its tag: the orders sync and the order
 * drain write `OtterOrder*` through the Prisma hook (a generation bump) and
 * bust nothing, and every bump lands before any bust that does follow. So an
 * outer miss right after a write could find the inner entry from before the
 * write and save it under the new version for the outer TTL.
 *
 * Inside this context `rangeScopedTags` gives an open range the open marker as
 * well as its tags, so the inner entry is ALSO keyed by its range's version:
 * a write that moves the outer version moves the inner one, in the same
 * order (bump after write, version read before data), and the inner read can
 * never be older than the version the outer saves under.
 */
export function runInVersionedSave<T>(fn: () => Promise<T>): Promise<T> {
  return versionedSave.run(true, fn)
}

export function inVersionedSave(): boolean {
  return versionedSave.getStore() === true
}

/**
 * Tags for a range-scoped read: the closed marker for a past range, otherwise
 * the broad tags plus month tags the caller already used (and, inside a
 * versioned save, the open marker too; see `runInVersionedSave`).
 */
export function rangeScopedTags(
  startDate: Date,
  endDate: Date,
  openTags: string[],
): string[] {
  if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) return openTags
  const [lo, hi] = startDate <= endDate ? [startDate, endDate] : [endDate, startDate]
  if (laDatesBetween(ymd(lo), ymd(hi)).length > MAX_CLOSED_DAYS) return openTags
  if (isClosedRange(endDate)) return [`${CLOSED_RANGE_TAG}${ymd(lo)}:${ymd(hi)}`]
  if (inVersionedSave()) return [`${OPEN_VERSIONED_TAG}${ymd(lo)}:${ymd(hi)}`, ...openTags]
  return openTags
}

/** Parse an open marker back into its range, or null if the tag is not one. */
export function parseOpenVersionedMarker(tag: string): { from: string; to: string } | null {
  if (!tag.startsWith(OPEN_VERSIONED_TAG)) return null
  return parseRange(tag.slice(OPEN_VERSIONED_TAG.length))
}

function parseRange(s: string): { from: string; to: string } | null {
  const [from, to] = s.split(":")
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from ?? "") || !/^\d{4}-\d{2}-\d{2}$/.test(to ?? "")) {
    return null
  }
  return { from, to }
}

/** Parse a marker back into its range, or null if the tag is not one. */
export function parseClosedMarker(tag: string): { from: string; to: string } | null {
  if (!tag.startsWith(CLOSED_RANGE_TAG)) return null
  const [from, to] = tag.slice(CLOSED_RANGE_TAG.length).split(":")
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from ?? "") || !/^\d{4}-\d{2}-\d{2}$/.test(to ?? "")) {
    return null
  }
  return { from, to }
}

/** FNV-1a, so a 56-day version list becomes a short key suffix. */
function hash(s: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(36)
}

/**
 * The version of a closed range right now: the global generation plus every
 * day's counter, in one MGET. Null when Redis is not configured.
 */
export async function closedRangeVersion(from: string, to: string): Promise<string | null> {
  const redis = getRedis()
  if (!redis) return null
  const days = laDatesBetween(from, to)
  const values = await redis.mget<(number | string | null)[]>(GEN_KEY, ...days.map(dayKey))
  const parts = values.map((v) => String(Number(v ?? 0) || 0))
  return `${parts[0]}.${hash(parts.slice(1).join(","))}`
}

/**
 * The global generation alone, one GET, or null when Redis is not configured.
 *
 * For a saved read that is not dated at all (`saved-account-read.ts`: the
 * account's ingredient costs), so no day counter applies. Throws when the
 * read fails; the caller then does not save.
 */
export async function closedGeneration(): Promise<string | null> {
  const redis = getRedis()
  if (!redis) return null
  const value = await redis.get<number | string | null>(GEN_KEY)
  return String(Number(value ?? 0) || 0)
}

/* ------------------------------------------------------------------------ */
/* Writers                                                                  */
/* ------------------------------------------------------------------------ */

async function incrGeneration(): Promise<void> {
  const redis = getRedis()
  if (!redis) return
  try {
    await redis.incr(GEN_KEY)
  } catch (err) {
    // A failed bump must not fail the write that triggered it. The TTL caps
    // how long a missed bump can show an old figure.
    console.error("[cache] closed-gen bump failed", err)
  }
}

/*
 * Global bumps are coalesced so a writer that issues hundreds of statements
 * does not issue hundreds of INCRs, without ever skipping the one that
 * matters: a bump must START after the write it follows. A bump not yet
 * started is shared by every writer that arrives before it starts; once it is
 * in flight, the next writer queues exactly one more behind it.
 */
let chain: Promise<void> = Promise.resolve()
let queued: Promise<void> | null = null

export function bumpClosedGeneration(): Promise<void> {
  if (queued) return queued
  const next = chain.then(() => {
    queued = null
    return incrGeneration()
  })
  queued = next
  chain = next
  return next
}

/** Bump the counters of exactly these LA days. */
export async function bumpDays(dates: string[]): Promise<void> {
  const redis = getRedis()
  const unique = [...new Set(dates.map((d) => d.slice(0, 10)))]
  if (!redis || unique.length === 0) return
  try {
    const pipe = redis.pipeline()
    for (const d of unique) {
      pipe.incr(dayKey(d))
      pipe.expire(dayKey(d), DAY_VERSION_TTL)
    }
    await pipe.exec()
  } catch (err) {
    console.error("[cache] day-version bump failed", err)
  }
}

/**
 * Models whose rows feed a saved past-day figure. A write to any of these
 * bumps the generation; writes to anything else (page views, chat, check
 * ticks, monitoring) do not, or the crew's check-ins and every page view would
 * clear the cache.
 *
 * Adding a cached closed-range reader that reads a model not listed here is
 * how this goes stale: add the model in the same change.
 */
const FIGURE_MODELS: ReadonlySet<string> = new Set([
  "Account",
  "Store",
  "StoreFixedExpense",
  "OtterStore",
  "OtterDailySummary",
  "OtterHourlySummary",
  "OtterMenuCategory",
  "OtterMenuItem",
  "OtterOrder",
  "OtterOrderItem",
  "OtterOrderSubItem",
  "OtterItemMapping",
  "OtterSubItemMapping",
  "Invoice",
  "InvoiceLineItem",
  "Recipe",
  "RecipeIngredient",
  "CanonicalIngredient",
  "IngredientSkuMatch",
  "IngredientAlias",
  "DailyCogsItem",
  // Product usage reads add-ons for the items on the inventory list.
  "CountItem",
  "HarriBrand",
  "HarriDailyLabor",
  "HarriPositionDaily",
  "HarriTimekeepingAlert",
  "HarriShift",
  "HarriEmployee",
])

const WRITE_OPS: ReadonlySet<string> = new Set([
  "create",
  "createMany",
  "createManyAndReturn",
  "update",
  "updateMany",
  "updateManyAndReturn",
  "upsert",
  "delete",
  "deleteMany",
  "$executeRaw",
  "$executeRawUnsafe",
])

/**
 * Whether a Prisma operation should bump the generation. Raw `$executeRaw`
 * names no model, so it counts as a figure write: the safe direction.
 */
export function isFigureWrite(model: string | undefined, operation: string): boolean {
  if (!WRITE_OPS.has(operation)) return false
  if (!model) return true
  return FIGURE_MODELS.has(model)
}

/**
 * Whether a write's result says it touched no row: `$executeRaw` returns the
 * affected-row count, `createMany`/`updateMany`/`deleteMany` return
 * `{ count }`. The change-only sync upserts (`@/lib/upsert-changed`) usually
 * affect nothing, and a write that changed no row cannot have moved a saved
 * figure, so it must not clear the cache.
 */
export function wroteNoRows(result: unknown): boolean {
  if (result === 0) return true
  if (result !== null && typeof result === "object" && !Array.isArray(result)) {
    const keys = Object.keys(result)
    return keys.length === 1 && keys[0] === "count" && (result as { count: unknown }).count === 0
  }
  return false
}

const scoped = new AsyncLocalStorage<true>()

export function inScopedWrites(): boolean {
  return scoped.getStore() === true
}

/**
 * Run a writer that only touches the given LA dates (`YYYY-MM-DD`) without a
 * global bump per write; afterwards, bump exactly those days. In `finally`,
 * because a writer that failed halfway may still have written. If `dates`
 * cannot answer, fall back to the global bump.
 */
export async function withScopedWrites<T>(
  dates: () => string[],
  fn: () => Promise<T>,
): Promise<T> {
  try {
    return await scoped.run(true, fn)
  } finally {
    let written: string[] | null
    try {
      written = dates()
    } catch {
      written = null
    }
    if (written === null) await bumpClosedGeneration()
    else await bumpDays(written)
  }
}

/* ------------------------------------------------------------------------ */
/* Inventory                                                                */
/* ------------------------------------------------------------------------ */

/**
 * Saved Inventory boards (the home screen and its tabs, `adapters/inventory-
 * home.ts`) on the same version scheme, with one more counter.
 *
 * The boards read the figure models above (sales, invoices, recipes,
 * mappings) AND the inventory's own: counts, waste, the count list, lead
 * times, the forecast. Those are not figure models, deliberately: every tap
 * of a count walk writes one, and that must not throw away every saved P&L.
 * So they bump their own counter, `cache:inv-gen`, and only an Inventory
 * board's version reads it.
 *
 * A board's version is that counter, the global generation, and the day
 * counters for the last `INVENTORY_DAYS` LA days (the hourly sync bumps only
 * the days it wrote, and Bought vs sold reads five weeks of them). Same
 * ordering as everything here: writers bump after writing, the board reads
 * the version before its data.
 *
 * Known limits, each bounded by `INVENTORY_TTL`:
 * - A sync's scoped write to a day older than `INVENTORY_DAYS` moves no
 *   counter this version reads. The syncs write today and yesterday; an older
 *   backfill is a manual run, which bumps the global generation.
 * - "Now" moves on its own: To order and days-until-out are worked out as of
 *   the moment the board was built. The key carries the LA date, so a board
 *   never outlives its day, and the TTL keeps it within minutes of now.
 * - A person's display name (`User`) is not watched: a rename shows on a
 *   finished count's "by" line when the TTL runs out.
 * - The item forecast To order reads is written by the ML job, outside this
 *   Prisma client, so no write here can bump for it: a new night's forecast
 *   reaches the boards when the TTL runs out.
 */
const INVENTORY_MODELS: ReadonlySet<string> = new Set([
  "StockCount",
  "StockCountLine",
  "InventoryAdjustment",
  "CountItem",
  "VendorLeadTime",
  "IngredientModelState",
  "CrewMember",
  "StockTransfer",
  "StockTransferDismissal",
  "SentOrder",
  "NotBuying",
  // A day marked closed takes its sales out of To order and run-out.
  "CheckClosure",
])

/** Ten minutes. The backstop for "now" moving, not the invalidation. */
export const INVENTORY_TTL = 10 * 60

/**
 * The shape of a saved board. The data version above says when the rows a
 * board read have changed; this says when the code that builds and reads a
 * board has. Bump it in any change to what a board holds or means (a field
 * added, renamed or read differently), so a deploy never hands new code a
 * board the old code saved, which would otherwise be served for up to
 * `INVENTORY_TTL` after the deploy.
 *
 * 2: the shared item flow (Not accounted for's `MissingRow` with sold, trim,
 *    thrown out, short and `rough`; Bought vs sold's rows with `rough`,
 *    `unit` and `unchecked`; To order on the flow). 1 was the unversioned
 *    key of #340.
 * 3: moves between stores (2026-12-17): every flow carries moved in and out,
 *    Inventory made plain's rows their moves, its week the "Did this move?"
 *    questions.
 * 4: the same, after review: rows carry the moves since the last inventory
 *    (`since`), a store's week what the move sheet places a move by (`plan`,
 *    `endLabel`), a question the week it was asked about (`weekId`), the bar
 *    a moved-out share.
 * 5: the owner's units (2026-12-22): the same figures said in bottles, heads,
 *    bags and boxes, and To order's quantities in them too.
 * 6: To order's box comes from Items & sizes and carries both its words (`buy`).
 * 7: To order's vendors carry their delivery days.
 * 8: To order's lines carry the size of the box they are bought in (`per`),
 *    and the orders marked as sent are saved too.
 * 9: To order's own page (2026-12-26): lines say in how many days they must be
 *    ordered, and a sent order carries what was asked for beside what was billed.
 */
export const INVENTORY_BOARD_SHAPE = 9

/** A saved board's Redis key (before the environment namespace `cached` adds). */
export const savedBoardKey = (board: string, accountId: string, version: string) =>
  `counter:inventory:v${INVENTORY_BOARD_SHAPE}:${board}:${accountId}:${version}`

/** Day counters an Inventory board's version reads: Bought vs sold's five weeks, and a week to spare. */
const INVENTORY_DAYS = 42

const INV_GEN_KEY = "cache:inv-gen"

/** Whether a Prisma operation should bump the inventory counter. */
export function isInventoryWrite(model: string | undefined, operation: string): boolean {
  if (!WRITE_OPS.has(operation)) return false
  // A raw write names no model; the global bump already covers it, and every
  // board's version reads the global generation too.
  return model !== undefined && INVENTORY_MODELS.has(model)
}

/**
 * One Redis counter, bumped with the coalescing `bumpClosedGeneration` uses:
 * a bump not yet started is shared by every writer that arrives before it
 * starts; once it is in flight the next writer queues exactly one more. So a
 * batch save is never one INCR per row, and a bump always starts after the
 * write it follows.
 */
function coalescedCounter(key: string): () => Promise<void> {
  let chain: Promise<void> = Promise.resolve()
  let queued: Promise<void> | null = null
  const incr = async (): Promise<void> => {
    const redis = getRedis()
    if (!redis) return
    try {
      await redis.incr(key)
    } catch (err) {
      // A failed bump must not fail the write that triggered it; the TTL caps it.
      console.error(`[cache] ${key} bump failed`, err)
    }
  }
  return () => {
    if (queued) return queued
    const next = chain.then(() => {
      queued = null
      return incr()
    })
    queued = next
    chain = next
    return next
  }
}

const bumpInv = coalescedCounter(INV_GEN_KEY)

/** After a write to an inventory model. A count walk's batch save is at most two INCRs. */
export function bumpInventoryGeneration(): Promise<void> {
  return bumpInv()
}

/**
 * An Inventory board's version right now, one MGET, or null when Redis is not
 * configured (then the board is not saved at all). `today` is the LA date the
 * board is built for; it is part of the version, so a board never crosses
 * midnight.
 */
export async function inventoryVersion(today: string = todayInLA()): Promise<string | null> {
  const redis = getRedis()
  if (!redis) return null
  const days = laDatesBetween(addDaysLA(today, -(INVENTORY_DAYS - 1)), today)
  const values = await redis.mget<(number | string | null)[]>(GEN_KEY, INV_GEN_KEY, ...days.map(dayKey))
  const parts = values.map((v) => String(Number(v ?? 0) || 0))
  return `${today}.${parts[0]}.${parts[1]}.${hash(parts.slice(2).join(","))}`
}

/* ------------------------------------------------------------------------ */
/* Decisions                                                                */
/* ------------------------------------------------------------------------ */

/**
 * Saved Decisions loads (`adapters/decisions.ts`: the view, the settled and
 * forecast-provenance halves of the week, run-out, and the plan's stores and
 * menu), on the same scheme with one more counter, `cache:dec-gen`.
 *
 * What Decisions reads beyond figures and inventory, and how each moves it:
 * - Written by the app (the hook in `@/lib/prisma`, `isDecisionsWrite`): the
 *   decision log, the stored verdict line, alerts, and the ML tables below
 *   when the app writes them.
 * - Written by the Python jobs straight to Postgres, which no hook here sees:
 *   the forecasts, model runs and evaluations, elasticity, growth
 *   opportunities, anomalies, weather and events. The nightly ML workflow ends
 *   by calling `/api/cron/alerts-ingest` (the weather and events sync runs an
 *   hour before it), and that route bumps this counter before it does
 *   anything else.
 *
 * A board's version is this counter, the inventory counter (run-out reads the
 * shelf), the global generation, and the day counters for the last
 * `DECISIONS_DAYS` LA days (labour history reaches back 60). The LA date is
 * part of it, so nothing crosses midnight.
 *
 * Known limits, bounded by `DECISIONS_TTL`: a Python job run by hand during
 * the day (not followed by alerts-ingest), and a scoped sync write older than
 * `DECISIONS_DAYS`.
 */
const DECISIONS_MODELS: ReadonlySet<string> = new Set([
  "Alert",
  "AnomalyEvent",
  "DecisionLog",
  "DecisionVerdict",
  "GrowthOpportunity",
  "StoreWeatherSignal",
  "StoreEventSignal",
  "StoreEventDetailSignal",
  "MlTrainingRun",
  "MlForecastEvaluation",
  "MenuItemElasticity",
  "OperatorGateDailyVerdict",
  "CheckClosure",
])

/**
 * One hour. Decisions reads by business day, so "now" does not move its
 * figures; this bounds only the writes no counter sees.
 */
export const DECISIONS_TTL = 60 * 60

/**
 * The shape of a saved Decisions load, as `INVENTORY_BOARD_SHAPE` is for the
 * Inventory boards: bump it in any change to what a saved load holds or means
 * (`DecisionsView`, `SettledDay`, `DayProvenance`, `RunOut`, the plan's stores
 * or menu), so a deploy never hands new code a load the old code saved. Without
 * it, that load would be served for up to `DECISIONS_TTL` after the deploy.
 *
 * 1: the first saved Decisions loads.
 * 2: today is moved by the orders so far, and carries `updated`.
 */
export const DECISIONS_SHAPE = 2

/** A saved Decisions load's Redis key (before the environment namespace `cached` adds). */
export const savedDecisionsKey = (load: string, scope: string, version: string) =>
  `counter:decisions:v${DECISIONS_SHAPE}:${load}:${scope}:${version}`

/** Day counters a Decisions version reads: labour history's 60 days and a few to spare. */
const DECISIONS_DAYS = 63

const DEC_GEN_KEY = "cache:dec-gen"

/** Whether a Prisma operation should bump the Decisions counter. */
export function isDecisionsWrite(model: string | undefined, operation: string): boolean {
  if (!WRITE_OPS.has(operation)) return false
  return model !== undefined && DECISIONS_MODELS.has(model)
}

const bumpDec = coalescedCounter(DEC_GEN_KEY)

/** After a write Decisions reads, or when the nightly ML run has finished writing. */
export function bumpDecisionsGeneration(): Promise<void> {
  return bumpDec()
}

/**
 * The Decisions counter alone, one GET, or null when Redis is not configured.
 * For a saved read whose only unhooked input is an ML table (the Labor
 * page's schedule reads, `staffing-curve.ts`), so the inventory counter and
 * the LA date `decisionsVersion` carries do not retire it. Throws when the
 * read fails; the caller then does not save.
 */
export async function decisionsGeneration(): Promise<string | null> {
  const redis = getRedis()
  if (!redis) return null
  const value = await redis.get<number | string | null>(DEC_GEN_KEY)
  return String(Number(value ?? 0) || 0)
}

/**
 * A Decisions load's version right now, one MGET, or null when Redis is not
 * configured (then nothing is saved).
 */
export async function decisionsVersion(today: string = todayInLA()): Promise<string | null> {
  const redis = getRedis()
  if (!redis) return null
  const days = laDatesBetween(addDaysLA(today, -(DECISIONS_DAYS - 1)), today)
  const values = await redis.mget<(number | string | null)[]>(GEN_KEY, INV_GEN_KEY, DEC_GEN_KEY, ...days.map(dayKey))
  const parts = values.map((v) => String(Number(v ?? 0) || 0))
  return `${today}.${parts[0]}.${parts[1]}.${parts[2]}.${hash(parts.slice(3).join(","))}`
}
