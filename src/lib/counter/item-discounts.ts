import { Prisma, type PrismaClient } from "@/generated/prisma/client"
import { prisma } from "@/lib/prisma"
import { cached, stableKey } from "@/lib/cache/cached"
import { otterRangeTags, rangeTtl } from "@/lib/cache/range"
import { batchedWindows } from "@/lib/counter/window-batch"

/**
 * What an item actually collected once the deals came off — the one function
 * every per-item margin reads its discount from.
 *
 * `DailyCogsItem.salesRevenue` (and `OtterMenuItem`'s totals under it) is the
 * price BEFORE discounts. On a buy-one-get-one that is twice what the kitchen
 * is paid: the delivery-app "Signature Double Patty & Cheese Slider" rings up
 * as 2 × $13.49 with a −$13.49 discount on the order, so a margin over
 * `salesRevenue` read ~11% food cost on a plate that really runs ~23%. COGS was
 * never wrong — each slider is costed — only the denominator was. The P&L
 * already takes discounts off on their own line (GL 4110), so this is about
 * per-item margins agreeing with it, not about the statement.
 *
 * Discounts live on the ORDER (`OtterOrder.discount`, signed negative), not
 * the line, so `allocateOrderDiscount` decides which items an order's discount
 * belongs to. Spreading it by subtotal share is wrong for the case that
 * matters: on a BOGO order that also bought fries, a third of the free slider
 * landed on the fries (measured: Loaded Fries read 36% off, Straight-Cut 31%,
 * neither of which runs a deal). So a discount that is a whole number of some
 * item's unit price goes to that item; anything else is spread by value.
 *
 * Applied as a SHARE (`discount / gross`, both from the order feed) to the
 * POS-rollup revenue rather than by subtracting dollars, because the two feeds
 * are known to disagree by a few percent on quantity (see `menu-item.ts`'s
 * channel note); a share carries across that gap, a dollar figure would not.
 */
export interface ItemDiscount {
  /** Line value on the order feed — price × quantity — before discounts. */
  gross: number
  /** Dollars of order discount attributed to the item, as a POSITIVE number. */
  discount: number
}

export interface ItemDiscountEntry extends ItemDiscount {
  /** The same split by `OtterOrder.platform` ("ubereats", "doordash", …). */
  byPlatform: Map<string, ItemDiscount>
  /**
   * The same split by `OtterOrder.storeId`. A deal is a store's: an item on
   * BOGO at one store and full price at another has two shares, and folding
   * them into one would discount the second store's sales by the first's
   * deal. `item-economics.ts` applies these per store slice. Optional only so
   * a hand-built entry (a test, a caller with one store) can omit it; absent,
   * the item-wide share applies everywhere.
   */
  byStore?: Map<string, ItemDiscount>
}

/**
 * A deal is "running" on an item when more than this share of what it rang up
 * was taken back off. 10% is above the everyday noise of one-off promo codes
 * (the combos run ~4%) and well below a BOGO (~50%).
 */
export const DEAL_THRESHOLD = 0.1

/** Discount over gross, clamped to [0, 1]; 0 with nothing to divide by. */
export function discountShare(d: ItemDiscount | null | undefined): number {
  if (!d || !(d.gross > 0) || !(d.discount > 0)) return 0
  return Math.min(1, d.discount / d.gross)
}

/** One line of a discounted order, as `allocateOrderDiscount` reads it. */
interface OrderLine {
  name: string
  price: number
  quantity: number
}

/** Cents of slack when testing "is this discount a whole number of that price". */
const PRICE_MATCH_TOLERANCE = 0.02

/**
 * Who an order's discount belongs to, as dollars per item name.
 *
 * A discount equal to a whole number of one item's unit price, with at least
 * as many paid units of it as free ones, is that item's deal — the BOGO shape, `−$13.49` on
 * `2 × $13.49`. Where several items fit, the one with the most units wins,
 * since a buy-one-get-one needs at least two. Anything else is spread across
 * the items by their share of the order's value.
 */
export function allocateOrderDiscount(discount: number, lines: OrderLine[]): Map<string, number> {
  const out = new Map<string, number>()
  if (!(discount > 0) || lines.length === 0) return out

  const matches = lines
    .filter((l) => l.price > 0 && l.quantity > 0)
    .filter((l) => {
      const units = Math.round(discount / l.price)
      return (
        units >= 1 &&
        // A free unit needs a paid one beside it: "$3 off" on one $3 side
        // is a coupon, not that side's deal.
        units * 2 <= l.quantity &&
        Math.abs(units * l.price - discount) <= PRICE_MATCH_TOLERANCE
      )
    })
    .sort((a, b) => b.quantity - a.quantity)
  if (matches.length > 0) {
    out.set(matches[0].name, discount)
    return out
  }

  const total = lines.reduce((t, l) => t + Math.max(0, l.price * l.quantity), 0)
  if (!(total > 0)) return out
  for (const l of lines) {
    const value = Math.max(0, l.price * l.quantity)
    if (value === 0) continue
    out.set(l.name, (out.get(l.name) ?? 0) + (discount * value) / total)
  }
  return out
}

/**
 * Per item name (the order feed's `OtterOrderItem.name`), the gross and the
 * discount attributed to it over the window, overall and per platform.
 *
 * `accountId` is the tenancy boundary: the stores are re-checked against it in
 * both queries, so a store id that is not this account's contributes nothing.
 */
export async function getItemDiscounts(input: {
  accountId: string
  storeIds: string[]
  startDate: Date
  endDate: Date
  /** Limit to one item name — the menu item page. */
  itemName?: string
  /** Defaults to the app client; the chat tools pass their context's. */
  db?: Pick<PrismaClient, "$queryRaw">
}): Promise<Map<string, ItemDiscountEntry>> {
  const { accountId, storeIds, startDate, endDate, itemName } = input
  if (storeIds.length === 0) return new Map()
  const db = input.db ?? prisma
  // Cached like the commission read beside it (`./commission`): the same
  // orders feed, so the same tags, and an order sync that writes these days
  // drops it. Twelve readers ask for it (menu, recipes, product mix, chat),
  // and on a cold database it was the slowest read on those pages.
  const rows = await cached(
    // `itemdisc3:` since 2026-11-20: the window became half-open (see below).
    `counter:itemdisc3:${stableKey({
      a: accountId,
      ids: [...storeIds].sort(),
      from: startDate,
      to: endDate,
      only: itemName ?? "",
    })}`,
    rangeTtl(endDate),
    otterRangeTags(startDate, endDate),
    () => loadItemDiscountRows(db, { accountId, storeIds, startDate, endDate, itemName }),
  )
  return fromRows(rows)
}

const DAY_MS = 86_400_000

function utcDayFloor(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()))
}

/** One item's figures, flattened so the result can be cached as JSON. */
interface ItemDiscountRow {
  name: string
  gross: number
  discount: number
  byPlatform: Array<[string, ItemDiscount]>
  byStore: Array<[string, ItemDiscount]>
}

function fromRows(rows: ItemDiscountRow[]): Map<string, ItemDiscountEntry> {
  return new Map(
    rows.map((r) => [
      r.name,
      { gross: r.gross, discount: r.discount, byPlatform: new Map(r.byPlatform), byStore: new Map(r.byStore) },
    ]),
  )
}

async function loadItemDiscountRows(
  db: Pick<PrismaClient, "$queryRaw">,
  input: { accountId: string; storeIds: string[]; startDate: Date; endDate: Date; itemName?: string },
): Promise<ItemDiscountRow[]> {
  const { accountId, storeIds, itemName } = input
  const out = new Map<string, ItemDiscountEntry>()
  const only = itemName ?? null
  // Half-open, by whole days — the same window `./commission` reads. A
  // `BETWEEN start AND 23:59:59.000` bound dropped every order stamped in the
  // last second of the range's final day.
  const from = utcDayFloor(input.startDate)
  const toExclusive = new Date(utcDayFloor(input.endDate).getTime() + DAY_MS)

  // On the app's client, read with every other window of these stores asked
  // for in this render (the range and its comparison on Menu and Product
  // mix): one statement per query, each window's part exactly as before.
  // One window alone reads exactly as before.
  const span: Span = [from, toExclusive]
  const { grossRows, discountedLines } =
    db === prisma
      ? (
          await batchedWindows({
            group: `item-disc|${accountId}|${[...storeIds].sort().join(",")}|${only ?? ""}`,
            window: span,
            key: ([f, t]) => `${f.getTime()}|${t.getTime()}`,
            loadMany: (spans) =>
              spans.length === 1
                ? readOrderLinesOneSpan(prisma, accountId, storeIds, only, spans[0]).then((r) => [[r]])
                : readOrderLines(prisma, accountId, storeIds, only, spans),
          })
        )[0]
      : await readOrderLinesOneSpan(db, accountId, storeIds, only, span)

  const entryFor = (name: string) => {
    const entry = out.get(name) ?? { gross: 0, discount: 0, byPlatform: new Map(), byStore: new Map() }
    out.set(name, entry)
    return entry
  }
  const platformOf = (entry: ItemDiscountEntry, platform: string) => {
    const p = entry.byPlatform.get(platform) ?? { gross: 0, discount: 0 }
    entry.byPlatform.set(platform, p)
    return p
  }
  const storeOf = (entry: ItemDiscountEntry, storeId: string) => {
    const byStore = (entry.byStore ??= new Map())
    const p = byStore.get(storeId) ?? { gross: 0, discount: 0 }
    byStore.set(storeId, p)
    return p
  }

  for (const r of grossRows) {
    const gross = Number(r.gross) || 0
    const entry = entryFor(r.name)
    entry.gross += gross
    platformOf(entry, r.platform).gross += gross
    if (r.storeId) storeOf(entry, r.storeId).gross += gross
  }

  const orders = new Map<
    string,
    { platform: string; storeId: string; discount: number; lines: OrderLine[] }
  >()
  for (const r of discountedLines) {
    const o = orders.get(r.orderId) ?? {
      platform: r.platform,
      storeId: r.storeId,
      discount: Number(r.discount) || 0,
      lines: [],
    }
    o.lines.push({ name: r.name, price: Number(r.price) || 0, quantity: Number(r.quantity) || 0 })
    orders.set(r.orderId, o)
  }
  for (const o of orders.values()) {
    for (const [name, dollars] of allocateOrderDiscount(o.discount, o.lines)) {
      if (only !== null && name !== only) continue
      const entry = entryFor(name)
      entry.discount += dollars
      platformOf(entry, o.platform).discount += dollars
      if (o.storeId) storeOf(entry, o.storeId).discount += dollars
    }
  }
  return [...out].map(([name, e]) => ({
    name,
    gross: e.gross,
    discount: e.discount,
    byPlatform: [...e.byPlatform],
    byStore: [...(e.byStore ?? [])],
  }))
}

/** A half-open `[from, toExclusive)` window of whole UTC (= LA calendar) days. */
type Span = [from: Date, toExclusive: Date]

interface GrossRow {
  name: string
  platform: string
  storeId: string
  gross: number
}

interface DiscountedLine {
  orderId: string
  platform: string
  storeId: string
  discount: number
  name: string
  price: number
  quantity: number
}

/** The two order reads for one window: the queries as they have always been. */
async function readOrderLinesOneSpan(
  db: Pick<PrismaClient, "$queryRaw">,
  accountId: string,
  storeIds: string[],
  only: string | null,
  [from, toExclusive]: Span,
): Promise<{ grossRows: GrossRow[]; discountedLines: DiscountedLine[] }> {
  // Order lines are read through each order in the window (LATERAL with
  // OFFSET 0, so the planner cannot fold it back into a hash join). Joined
  // plainly, Postgres scanned every line ever written (255k on the live
  // database, all but 36k outside a 30-day window): 5.1 s on a cold
  // database, 163 ms warm. Through the orders: 1.8 s cold, 79 ms warm, and
  // the same rows.
  const [grossRows, discountedLines] = await Promise.all([
    db.$queryRaw<GrossRow[]>`
      SELECT i."name" AS name,
             o."platform" AS platform,
             o."storeId" AS "storeId",
             SUM(i."price" * i."quantity")::float AS gross
      FROM "OtterOrder" o
      JOIN "Store" s ON s."id" = o."storeId"
      CROSS JOIN LATERAL (
        SELECT x."name", x."price", x."quantity"
        FROM "OtterOrderItem" x
        WHERE x."orderId" = o."id"
        OFFSET 0
      ) i
      WHERE s."accountId" = ${accountId}
        AND o."storeId" = ANY(${storeIds})
        AND o."referenceTimeLocal" >= ${from}
        AND o."referenceTimeLocal" < ${toExclusive}
        AND (${only}::text IS NULL OR i."name" = ${only})
      GROUP BY i."name", o."platform", o."storeId"`,
    // Every line of every discounted order — not only the named item's —
    // because whether the discount is that item's depends on what else the
    // order held.
    db.$queryRaw<DiscountedLine[]>`
      SELECT o."id" AS "orderId",
             o."platform" AS platform,
             o."storeId" AS "storeId",
             (-o."discount")::float AS discount,
             i."name" AS name,
             i."price"::float AS price,
             i."quantity"::float AS quantity
      FROM "OtterOrder" o
      JOIN "Store" s ON s."id" = o."storeId"
      CROSS JOIN LATERAL (
        SELECT x."name", x."price", x."quantity"
        FROM "OtterOrderItem" x
        WHERE x."orderId" = o."id"
        OFFSET 0
      ) i
      WHERE s."accountId" = ${accountId}
        AND o."storeId" = ANY(${storeIds})
        AND o."referenceTimeLocal" >= ${from}
        AND o."referenceTimeLocal" < ${toExclusive}
        AND o."discount" < 0
        AND (${only}::text IS NULL OR EXISTS (
          SELECT 1 FROM "OtterOrderItem" x WHERE x."orderId" = o."id" AND x."name" = ${only}
        ))`,
  ])
  return { grossRows, discountedLines }
}

/**
 * The two order reads for each window, one statement each: every window's
 * part is the single-window query unchanged, tagged with its position and
 * joined with `UNION ALL`, so each is planned and summed as it was on its own.
 * Returns, per window, one entry holding that window's rows.
 */
async function readOrderLines(
  db: Pick<PrismaClient, "$queryRaw">,
  accountId: string,
  storeIds: string[],
  only: string | null,
  spans: Span[],
): Promise<Array<Array<{ grossRows: GrossRow[]; discountedLines: DiscountedLine[] }>>> {
  // Each part is `readOrderLinesOneSpan`'s query for its window (read there
  // why it goes through the orders), tagged with the window's position.
  const grossParts = spans.map(([from, toExclusive], w) => Prisma.sql`
      SELECT ${w}::int AS "w",
             i."name" AS name,
             o."platform" AS platform,
             o."storeId" AS "storeId",
             SUM(i."price" * i."quantity")::float AS gross
      FROM "OtterOrder" o
      JOIN "Store" s ON s."id" = o."storeId"
      CROSS JOIN LATERAL (
        SELECT x."name", x."price", x."quantity"
        FROM "OtterOrderItem" x
        WHERE x."orderId" = o."id"
        OFFSET 0
      ) i
      WHERE s."accountId" = ${accountId}
        AND o."storeId" = ANY(${storeIds})
        AND o."referenceTimeLocal" >= ${from}
        AND o."referenceTimeLocal" < ${toExclusive}
        AND (${only}::text IS NULL OR i."name" = ${only})
      GROUP BY i."name", o."platform", o."storeId"`)
  const lineParts = spans.map(([from, toExclusive], w) => Prisma.sql`
      SELECT ${w}::int AS "w",
             o."id" AS "orderId",
             o."platform" AS platform,
             o."storeId" AS "storeId",
             (-o."discount")::float AS discount,
             i."name" AS name,
             i."price"::float AS price,
             i."quantity"::float AS quantity
      FROM "OtterOrder" o
      JOIN "Store" s ON s."id" = o."storeId"
      CROSS JOIN LATERAL (
        SELECT x."name", x."price", x."quantity"
        FROM "OtterOrderItem" x
        WHERE x."orderId" = o."id"
        OFFSET 0
      ) i
      WHERE s."accountId" = ${accountId}
        AND o."storeId" = ANY(${storeIds})
        AND o."referenceTimeLocal" >= ${from}
        AND o."referenceTimeLocal" < ${toExclusive}
        AND o."discount" < 0
        AND (${only}::text IS NULL OR EXISTS (
          SELECT 1 FROM "OtterOrderItem" x WHERE x."orderId" = o."id" AND x."name" = ${only}
        ))`)
  const [gross, lines] = await Promise.all([
    db.$queryRaw<Array<GrossRow & { w: number }>>(Prisma.join(grossParts, " UNION ALL ")),
    db.$queryRaw<Array<DiscountedLine & { w: number }>>(Prisma.join(lineParts, " UNION ALL ")),
  ])
  const out = spans.map(() => ({ grossRows: [] as GrossRow[], discountedLines: [] as DiscountedLine[] }))
  for (const { w, ...row } of gross) out[Number(w)]?.grossRows.push(row)
  for (const { w, ...row } of lines) out[Number(w)]?.discountedLines.push(row)
  return out.map((o) => [o])
}
