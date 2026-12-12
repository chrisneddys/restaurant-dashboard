import { prisma } from "@/lib/prisma"
import { getScopedStores } from "@/lib/account-stores"
import { unitsSold } from "@/lib/inventory/usage-math"
import { count, money, pct, plural } from "@/lib/counter/format"
import { toQueryBounds, type DateRange } from "@/lib/counter/date-range"
import {
  CHANNEL_FOR_PLATFORM,
  HOUSE_PLATFORMS,
  commissionRateFor,
} from "@/lib/counter/channel-mix"
import { channelById, type ChannelId } from "@/lib/counter/channels"
import { buildItemPlain, type ItemPlain } from "@/lib/counter/menu-item-plain"
import { loadOrderFeeGroups, totalCommission } from "@/lib/counter/commission"
import {
  discountShare,
} from "@/lib/counter/item-discounts"
import { getItemEconomics } from "@/lib/counter/item-economics"
import type { ChartSpec } from "@/lib/counter/chart-geometry"
import {
  awaitSections,
  classify,
  guardSection,
  type StreamedSections,
} from "@/lib/counter/adapters/types"
import { mapReady, type SectionData } from "@/lib/counter/section-data"
import type { FigureProps, MListRow } from "@/components/counter"

/**
 * One POS item — `P.catalogitem`
 * (`docs/counter/counter-prototype.html:6930`).
 *
 * "How it sells, what it costs, and which recipe is behind it."
 *
 * ## COMMISSION IS NOT RECORDED, AND THAT IS HALF THIS PAGE'S PROTOTYPE
 *
 * `P.catalogitem` asks for **Charged**, **Kept**, "$X to the marketplaces",
 * and a channel table with **Commission** and **Net each** columns. All of it
 * comes from `OtterOrder.commission`, and measured on 2026-08-28:
 *
 *   - 25,648 orders carry a commission ALL TIME,
 *   - **zero of the 10,339 orders in the trailing thirty days do**,
 *   - the last order carrying one is dated **2026-07-22**,
 *   - and two earlier whole months are empty the same way, so this is
 *     intermittent rather than a clean cutoff.
 *
 * `detailsFetchedAt` is set on 10,334 of those 10,339, so the details WERE
 * fetched and came back without a commission. Nothing here can repair that.
 *
 * The Orders page already met this and already answered it: an em dash and
 * "not recorded for this range", never a zero. `money(null)` is an em dash for
 * exactly this reason — **`$0.00` in a fee column is the claim that the
 * marketplaces took nothing**, which is a far worse error than an absence.
 *
 * This page went further, and the paragraph above described only the first
 * half of the answer until the figure was corrected. Commission and Net are
 * priced by the one commission function (`@/lib/counter/commission`): the
 * rate this store's marketplace actually took on the channel over the range —
 * recorded fees plus the store-rate estimate for orders sent without one,
 * over the after-discount ticket — applied to the item's after-discount
 * revenue. That is the same total the P&L's commission lines print, spread
 * over items. A channel with orders no rate covers reads "no rate on file",
 * never zero, and poisons the Kept total rather than shrinking it.
 *
 * ## What the channel table CAN say
 *
 * `OtterOrderItem` joins `OtterOrder.platform`, so units and revenue per
 * channel per item are real and measured — 3,782 of the flagship slider on
 * Uber Eats, 3,293 on DoorDash, 29 on Grubhub. Price is revenue over units.
 * Margin is against the PLATE cost, which does not vary by channel, so the
 * column reads what the kitchen keeps before the marketplace takes its share
 * — and the column header says so rather than implying a net margin nobody
 * can compute.
 *
 * ## The route is keyed by the item's NAME, not a recipe id
 *
 * The page the prototype draws is about a POS item; the recipe is one of the
 * things it reports. The editorial page at this path took a recipe id, so an
 * item with no recipe had no page at all — which is precisely the item this
 * page is most useful for.
 */

export interface ItemHeadline {
  title: string
  sub: string
  cells: FigureProps[]
  phoneCells: FigureProps[]
}

export interface ItemSeries {
  chart: ChartSpec
  meta: string
}

interface ItemChannelRow {
  key: string
  channel: string
  /** A `--ch-*` custom property NAME for the chip's tint. */
  tint: string
  price: string
  sold: string
  commission: string
  netEach: string
  margin: string
}

export interface ItemChannels {
  rows: ItemChannelRow[]
  phoneRows: MListRow[]
  meta: string
  /** Why two columns read the same three words on every row. */
  note: string
}

export interface ItemBehindRow {
  key: string
  title: string
  detail: string
  mapped: boolean
}

export interface ItemBehind {
  rows: ItemBehindRow[]
  actions: { label: string; href: string; primary?: boolean }[]
  meta: string
  /**
   * WHAT THIS SECTION CAN NOW DO, AND WHY IT MATTERS MORE THAN ITS SIZE.
   *
   * A recipe mapped to an Otter item is what makes a plate cost, a margin and
   * a COGS attribution possible for it. Measured, and the window matters: of
   * the 62 item names sold in the LAST 30 DAYS, 7 have no recipe. Over 90 days
   * it is 20 of 75; all-time it is 97 of 155, but that figure is mostly names
   * that stopped selling and describes the archive rather than the job.
   *
   * An unmapped item that is still selling is absent from margin, from menu
   * engineering, and from the food-cost figures drawn against the target.
   *
   * `mapOtterItemToRecipe` has always existed and the editorial recipe canvas
   * called it. The Counter rebuild's only control here was a button reading
   * "Map N of these modifiers" that navigated to `/dashboard/recipes` and
   * mapped nothing.
   *
   * The mapping is written for EVERY store on the account, which is the
   * action's own behaviour and the right one: an item name is the POS's, not a
   * location's, and a recipe mapped at Hollywood and not at Glendale would
   * make the same burger costed in one place and free in the other.
   */
  otterItemName: string
  /** Whether a recipe is already mapped — the button says map or change. */
  mapped: boolean
  /** Every recipe on the account, for the picker. */
  recipes: Array<{ id: string; name: string }>
  /**
   * How many modifiers sold with this item have no recipe.
   *
   * Stated, not offered. `mapOtterSubItemToRecipe` needs a `skuId` that this
   * page does not carry, so a control here would be a button that could not
   * complete — the thing this codebase does not ship. The note says the number
   * so the gap is visible rather than silent.
   */
  unmappedModifiers: number
}

export interface MenuItemSections {
  /** One plate made plain (`menu-item-plain.ts`): what it keeps, by channel. */
  plain: SectionData<ItemPlain>
  headline: SectionData<ItemHeadline>
  series: SectionData<ItemSeries>
  channels: SectionData<ItemChannels>
  behind: SectionData<ItemBehind>
}

interface MenuItemInput {
  slug: string
  range: DateRange
  storeId: string | null
  accountId: string
}

/** Modifiers listed under "Behind it" before the row stops naming them. */
const MAX_MODIFIERS = 6

/**
 * The same slug the catalog table builds its links from. Not injective in
 * principle; in practice this menu's sixty-one names produce sixty-one slugs,
 * and a collision resolves to the better-selling item rather than a 404.
 */
export const slugOf = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")

interface ItemData {
  name: string
  categories: string[]
  qty: number
  /** Rung-up revenue, BEFORE discounts — the POS rollup. */
  revenue: number
  /** Share of `revenue` the deals took back off, 0..1 (`item-discounts.ts`). */
  discountShare: number
  /** True above `DEAL_THRESHOLD` — a BOGO or a standing promo on this item. */
  dealRunning: boolean
  daily: { date: string; qty: number }[]
  plateCost: number | null
  margin: number | null
  mapped: boolean
  /** The mapped recipe, for the plain answer's link. */
  recipeId: string | null
  recipeLines: number | null
  /**
   * `commission` is the marketplace's cut at this store's contract rate, or
   * `null` where the schema publishes no rate for the channel. Never `0` for
   * an unknown — a fee we cannot price is not a fee of nothing.
   */
  byChannel: {
    channel: ChannelId
    qty: number
    revenue: number
    /** Dollars of order discount attributed to this item on this channel. */
    discount: number
    commission: number | null
  }[]
  modifiers: { name: string; qty: number; revenue: number; mapped: boolean }[]
  /** True when ANY order in the window carries a commission. Measured: false. */
  feesRecorded: boolean
  /** How many item names sell on BOTH the in-house POS and a marketplace. */
  namesOnBoth: number
  /** How many item names the order feed carries at all, in this window. */
  namesTotal: number
  /** Every recipe on the account, for the mapping picker. */
  recipes: Array<{ id: string; name: string }>
}

async function loadItem(input: MenuItemInput): Promise<ItemData | null> {
  const { slug, range, storeId, accountId } = input
  const { startDate, endDate } = toQueryBounds(range)

  const stores = await getScopedStores(accountId, storeId ?? null)
  const storeIds = stores.map((s) => s.id)
  if (storeIds.length === 0) return null

  const where = { storeId: { in: storeIds }, date: { gte: startDate, lte: endDate } }

  // The slug is resolved against what actually SOLD in the window, because
  // that is what every other figure on this page is scoped to. An item that
  // sold nothing here has no page here.
  const sold = await prisma.otterMenuItem.findMany({
    where: { ...where, isModifier: false },
    select: {
      itemName: true,
      category: true,
      date: true,
      fpQuantitySold: true,
      tpQuantitySold: true,
      fpTotalSales: true,
      tpTotalSales: true,
    },
  })
  const mine = sold.filter((r) => slugOf(r.itemName) === slug)
  if (mine.length === 0) return null
  const name = mine[0].itemName

  const daily = new Map<string, number>()
  const categories = new Set<string>()
  let qty = 0
  let revenue = 0
  for (const r of mine) {
    const q = unitsSold(r)
    qty += q
    revenue += Number(r.fpTotalSales ?? 0) + Number(r.tpTotalSales ?? 0)
    categories.add(r.category?.trim() ? r.category.trim() : "Uncategorized")
    const key = r.date.toISOString().slice(0, 10)
    daily.set(key, (daily.get(key) ?? 0) + q)
  }

  const [economics, mapping, channelRows, modifierRows, feeCount, nameSpread, recipeList] =
    await Promise.all([
    // Plate cost, discount and margin — the shared definition, the same
    // figures the catalog row for this item prints. COSTED rows only: this
    // summed every status, so units sold while the item was unmapped pulled
    // its plate cost down at $0 apiece.
    getItemEconomics({ accountId, storeIds, startDate, endDate, itemName: name }),
    prisma.otterItemMapping.findFirst({
      where: { storeId: { in: storeIds }, otterItemName: name },
      select: { recipeId: true },
    }),
    // Grouped by STORE as well as platform, because the commission rate is a
    // per-store contract (`Store.uberCommissionRate`, `doordashCommissionRate`)
    // and two stores on one account can hold different ones. Summing the
    // platform first and applying one rate afterwards would price this item's
    // commission at whichever store happened to be first.
    prisma.$queryRaw<{ storeId: string; platform: string; qty: number; revenue: number }[]>`
      SELECT o."storeId" AS "storeId",
             o."platform" AS platform,
             SUM(i."quantity")::float AS qty,
             SUM(i."price" * i."quantity")::float AS revenue
      FROM "OtterOrderItem" i
      JOIN "OtterOrder" o ON o."id" = i."orderId"
      WHERE o."storeId" = ANY(${storeIds})
        AND o."referenceTimeLocal" BETWEEN ${startDate} AND ${endDate}
        AND i."name" = ${name}
      GROUP BY o."storeId", o."platform"`,
    prisma.$queryRaw<{ name: string; qty: number; revenue: number }[]>`
      SELECT s."name" AS name,
             SUM(s."quantity")::float AS qty,
             SUM(s."price" * s."quantity")::float AS revenue
      FROM "OtterOrderSubItem" s
      JOIN "OtterOrderItem" i ON i."id" = s."orderItemId"
      JOIN "OtterOrder" o ON o."id" = i."orderId"
      WHERE o."storeId" = ANY(${storeIds})
        AND o."referenceTimeLocal" BETWEEN ${startDate} AND ${endDate}
        AND i."name" = ${name}
      GROUP BY s."name"
      ORDER BY 2 DESC
      LIMIT ${MAX_MODIFIERS}`,
    prisma.otterOrder.count({
      where: {
        storeId: { in: storeIds },
        referenceTimeLocal: { gte: startDate, lte: endDate },
        commission: { not: 0 },
      },
    }),
    // Every item name in the window with the two facts that matter: whether
    // it ever sold in-house and whether it ever sold on a marketplace. One
    // grouped scan, and it is what tells this page that a name showing three
    // marketplace channels is not the whole story.
    prisma.$queryRaw<{ name: string; house: boolean; market: boolean }[]>`
      SELECT i."name" AS name,
             bool_or(o."platform" = ANY(${HOUSE_PLATFORMS as string[]})) AS house,
             bool_or(NOT (o."platform" = ANY(${HOUSE_PLATFORMS as string[]}))) AS market
      FROM "OtterOrderItem" i
      JOIN "OtterOrder" o ON o."id" = i."orderId"
      WHERE o."storeId" = ANY(${storeIds})
        AND o."referenceTimeLocal" BETWEEN ${startDate} AND ${endDate}
      GROUP BY i."name"`,
    // The picker's options. Every recipe on the account, not only the sellable
    // ones: an item can legitimately map to a component recipe, and hiding
    // those would make some mappings impossible to express here.
    prisma.recipe.findMany({
      where: { accountId },
      select: { id: true, itemName: true },
      orderBy: { itemName: "asc" },
    }),
  ])
  const econ = economics.items.get(name) ?? null
  const discount = economics.discounts.get(name) ?? null

  const mappedModifiers = new Set(
    (
      await prisma.otterSubItemMapping.findMany({
        where: {
          storeId: { in: storeIds },
          otterSubItemName: { in: modifierRows.map((m) => m.name) },
        },
        select: { otterSubItemName: true },
      })
    ).map((m) => m.otterSubItemName),
  )

  // Channels the map does not name are LEFT OUT, not folded into house — the
  // rule `channel-mix.ts` states: folding a marketplace into the house channel
  // would report its volume as commission-free.
  const byChannel = new Map<
    ChannelId,
    { qty: number; revenue: number; discount: number; commission: number | null }
  >()
  const ratesByStore = new Map(stores.map((st) => [st.id, st]))
  const feeGroups = await loadOrderFeeGroups({ accountId, storeIds, startDate, endDate })
  /*
   * The rate this store's marketplace ACTUALLY took on this channel over the
   * range — the one commission function's total (recorded fees plus the
   * store-rate estimate) over the after-discount ticket it was charged on.
   * Applied to the item's after-discount revenue, so an item's fees summed
   * over every item land on the P&L's commission line for the same range.
   *
   * No marketplace orders in the range: the store's delivery rate, as set on
   * the store file. Any order on the channel that could not be priced: null,
   * because a commission that is partly unknown is not a smaller commission.
   */
  const rateCache = new Map<string, number | null>()
  const effectiveRate = (storeId: string, channel: ChannelId): number | null => {
    if (channel === "house") return 0
    const key = `${storeId}:${channel}`
    if (rateCache.has(key)) return rateCache.get(key) ?? null
    const t = totalCommission(
      feeGroups,
      ratesByStore,
      (g) => g.storeId === storeId && CHANNEL_FOR_PLATFORM[g.platform] === channel,
    )
    const rate =
      t.orders === 0
        ? commissionRateFor(channel, ratesByStore.get(storeId) ?? null)
        : t.amount === null || t.unknownOrders > 0 || t.ticket <= 0
          ? null
          : t.amount / t.ticket
    rateCache.set(key, rate)
    return rate
  }
  for (const r of channelRows) {
    const channel = CHANNEL_FOR_PLATFORM[r.platform]
    if (!channel) continue
    const acc = byChannel.get(channel) ?? {
      qty: 0,
      revenue: 0,
      discount: 0,
      commission: 0 as number | null,
    }
    const revenue = Number(r.revenue)
    acc.qty += Number(r.qty)
    acc.revenue += revenue
    // At the PLATFORM's share, not the item's: a BOGO that runs on Uber Eats
    // only must not discount the in-house price.
    const share = discountShare(discount?.byPlatform.get(r.platform))
    acc.discount += revenue * share
    // The marketplace's cut, at the rate `effectiveRate` reads off the one
    // commission function, on the price AFTER this platform's discount.
    const rate = effectiveRate(r.storeId, channel)
    acc.commission =
      acc.commission === null || rate === null ? null : acc.commission + revenue * (1 - share) * rate
    byChannel.set(channel, acc)
  }

  return {
    name,
    categories: [...categories].sort(),
    qty,
    revenue,
    discountShare: econ?.discountShare ?? discountShare(discount),
    dealRunning: econ?.dealRunning ?? false,
    daily: [...daily.entries()].sort().map(([date, q]) => ({ date, qty: q })),
    plateCost: econ?.plateCost ?? null,
    // Over what was COLLECTED: on a BOGO the rung-up revenue is twice the money.
    margin: econ?.marginPct ?? null,
    mapped: mapping !== null,
    recipeId: mapping?.recipeId ?? null,
    recipeLines: null,
    byChannel: [...byChannel.entries()]
      .map(([channel, v]) => ({ channel, ...v }))
      .sort((a, b) => b.qty - a.qty),
    modifiers: modifierRows.map((m) => ({
      name: m.name,
      qty: Number(m.qty),
      revenue: Number(m.revenue),
      mapped: mappedModifiers.has(m.name),
    })),
    feesRecorded: feeCount > 0,
    namesOnBoth: nameSpread.filter((r) => r.house && r.market).length,
    namesTotal: nameSpread.length,
    recipes: recipeList.map((r) => ({ id: r.id, name: r.itemName })),
  }
}

/** A channel this account holds no commission rate for — Grubhub, ChowNow, Caviar. */
const RATE_ABSENT = "no rate on file"

/** The order feed carries no row for this name, so there is no cut to take. */
const CHANNELS_ABSENT = "no channel data"

/**
 * What the kitchen keeps after the marketplaces take their share, or `null`
 * when any channel this item sold on publishes no rate.
 *
 * Null rather than a partial subtraction, for the reason the whole page is
 * careful about: a "Kept" that silently omits Grubhub's cut is a number an
 * owner would price a menu off, and it is wrong in the flattering direction.
 *
 * NO channel rows at all is the same claim by a different route, and it used
 * to fall straight through: `some` is false on an empty list, `taken` is 0,
 * and Kept came out equal to Charged under the words "after commission" — the
 * exact assertion this function was written to stop making. It is reachable.
 * `revenue` comes from the POS daily rollup matched by slug; `byChannel` is
 * built from the ORDER feed matched on the item's exact name, and skips any
 * platform `CHANNEL_FOR_PLATFORM` does not name. The note further down this
 * file exists because those two feeds are known to disagree about names.
 */
function keptOf(d: ItemData): number | null {
  if (d.byChannel.length === 0) return null
  if (d.byChannel.some((c) => c.commission === null)) return null
  const taken = d.byChannel.reduce((t, c) => t + (c.commission ?? 0), 0)
  return d.revenue * (1 - d.discountShare) - taken
}

function headlineOf(d: ItemData): ItemHeadline {
  const kept = keptOf(d)
  const soldCell: FigureProps = {
    label: "Sold",
    value: count(d.qty),
    delta: "in this range",
    deltaTone: "is-flat",
  }
  const marginCell: FigureProps = {
    label: "Counter margin",
    value: d.margin === null ? "—" : pct(d.margin, { scaled: true }),
    delta:
      d.margin === null
        ? "no costed sales"
        : d.dealRunning
          ? `deal running · ${pct(d.discountShare * 100, { scaled: true })} off, after discounts`
          : "after discounts, before the marketplace's share",
    deltaTone: d.dealRunning ? "is-down" : "is-flat",
  }

  return {
    title: d.name,
    sub: `${d.categories.join(" · ")} · ${plural(d.byChannel.length, "channel")}`,
    cells: [
      soldCell,
      {
        label: "Charged",
        value: money(d.revenue),
        delta:
          d.discountShare > 0
            ? `before ${money(d.revenue * d.discountShare)} of discounts`
            : "before commission",
        deltaTone: "is-flat",
      },
      {
        label: "Kept",
        // Charged LESS the marketplaces' cut. `keptOf` is null when any
        // channel this item sold on publishes no rate, because a total that
        // counts an unpriceable fee as zero is the same claim as "the
        // marketplaces took nothing" — which is what this cell printed while
        // it was `money(d.revenue)`, the expression the comment here used to
        // forbid directly above the line that did it.
        value: kept === null ? "—" : money(kept),
        delta:
          kept !== null
            ? d.discountShare > 0
              ? "after discounts and commission"
              : "after commission"
            : d.byChannel.length === 0
              ? CHANNELS_ABSENT
              : RATE_ABSENT,
        deltaTone: "is-flat",
      },
      {
        label: "Plate cost",
        value: d.plateCost === null ? "—" : money(d.plateCost, { cents: true }),
        delta: d.plateCost === null ? "no recipe costed it" : "per unit sold",
        deltaTone: "is-flat",
      },
      marginCell,
    ],
    phoneCells: [soldCell, marginCell],
  }
}

function seriesOf(d: ItemData): ItemSeries {
  return {
    chart: {
      type: "bars",
      h: 148,
      zero: true,
      labels: d.daily.map((r) => r.date.slice(5)),
      series: [{ name: "Units", color: "var(--ink)", data: d.daily.map((r) => r.qty) }],
      alt: `${d.name} units sold`,
    },
    meta: `${count(d.qty)} over ${plural(d.daily.length, "day")}`,
  }
}

function channelsOf(d: ItemData): ItemChannels {
  const feedQty = d.byChannel.reduce((t, c) => t + c.qty, 0)
  const feedGap = d.qty > 0 ? (feedQty - d.qty) / d.qty : 0
  const sellsInHouse = d.byChannel.some((c) => c.channel === "house")
  const marketOnly = !sellsInHouse && d.byChannel.length > 0
  const rows: ItemChannelRow[] = d.byChannel.map((c) => {
    const meta = channelById(c.channel)
    const price = c.qty > 0 ? c.revenue / c.qty : 0
    // What a unit actually brought in on this channel once its deal came off.
    const collected = c.qty > 0 ? (c.revenue - c.discount) / c.qty : 0
    // Against the PLATE cost, which does not vary by channel. This is what the
    // kitchen keeps before the marketplace takes its share, and the column
    // header says exactly that.
    const margin =
      d.plateCost !== null && collected > 0 ? 100 - (d.plateCost / collected) * 100 : null
    return {
      key: c.channel,
      channel: meta.name,
      tint: meta.markVar,
      price: money(price, { cents: true }),
      sold: count(c.qty),
      // The channel's own cut, and what a unit leaves behind once it is taken.
      // Both were `money(0)` and the gross price — a marketplace row asserting
      // in dollars that Uber took nothing.
      commission: c.commission === null ? RATE_ABSENT : money(c.commission),
      netEach:
        c.commission === null || c.qty <= 0
          ? RATE_ABSENT
          : money((c.revenue - c.discount - c.commission) / c.qty, { cents: true }),
      margin: margin === null ? "—" : pct(margin, { scaled: true }),
    }
  })

  return {
    rows,
    phoneRows: d.byChannel.map((c) => {
      const meta = channelById(c.channel)
      const price = c.qty > 0 ? c.revenue / c.qty : 0
      return {
        key: c.channel,
        title: meta.name,
        detail: `${count(c.qty)} sold`,
        value: money(price, { cents: true }),
        note: "each",
      }
    }),
    meta: `${plural(d.byChannel.length, "channel")} · by units`,
    note:
      // Two counts of the same item, both labelled Sold, one on top of the
      // other. `feedQty` is the ORDER feed; the strip is the POS's daily
      // rollup, which is what the catalog, Menu profit and the Menu hub all
      // read. Measured across the twelve biggest sellers the feed runs 1.5% to
      // 4.3% high, ~2.5% overall, on EVERY item — systematic, not noise — and
      // cancelled orders do not explain it: all 1,625 Sodas on the feed are
      // fulfilled. Nothing here can reconcile two of Otter's own feeds, so the
      // page says which one it is reading, the way the COGS items table
      // already says its rows do not sum to the figure above.
      // The channel list is BY ITEM NAME, and on this account the in-house
      // POS and the marketplaces use different names for the same food —
      // "Double Slider" in-house against "Signature Double Patty & Cheese
      // Slider (Chris' or Eddy's Way)" on the marketplaces. Measured, only
      // two of fifty-five names sell on both. A reader looking at three
      // marketplace rows would otherwise conclude this item is not sold in
      // the restaurant.
      (marketOnly
        ? `This name sells only on the marketplaces. The in-house POS uses DIFFERENT names ` +
          `for the same food — only ${count(d.namesOnBoth)} of ${count(d.namesTotal)} names on ` +
          `this account sell on both — so the same item is very likely in the restaurant under ` +
          `another name, and no figure here includes it. `
        : sellsInHouse && d.byChannel.length === 1
          ? `This name sells only in-house, and only ${count(d.namesOnBoth)} of ` +
            `${count(d.namesTotal)} names on this account sell on both the POS and a ` +
            `marketplace — so the marketplaces very likely carry the same food under another ` +
            `name. `
          : "") +
      `The Sold column counts the ORDER feed; the figure above counts the POS's daily ` +
      `rollup, which every other menu page reads. The feed runs about ` +
      `${pct(feedGap * 100, { scaled: true })} high on this item and does so on every ` +
      `item — cancelled orders do not account for it. ` +
      (d.feesRecorded
        ? "Margin is against the plate cost, which does not vary by channel."
        : `No order in this window carries a recorded fee — the last that did is dated ` +
          `22 Jul — so Commission and Net are priced at the store's CONTRACT rate, the ` +
          `same rule the P&L charges its Uber and DoorDash lines at. A channel with no ` +
          `rate on file reads "${RATE_ABSENT}" rather than zero, because a zero would ` +
          `say the marketplaces took nothing. Margin is against the PLATE cost, which ` +
          `does not vary by channel, so it is what the kitchen keeps before the ` +
          `marketplace's share.`),
  }
}

function plainOf(d: ItemData): ItemPlain {
  return buildItemPlain({
    name: d.name,
    qty: d.qty,
    plateCost: d.plateCost,
    dealRunning: d.dealRunning,
    mapped: d.mapped,
    unmappedModifiers: d.modifiers.filter((m) => !m.mapped).length,
    channels: d.byChannel.map((c) => {
      const meta = channelById(c.channel)
      return { channel: meta.name, tint: meta.markVar, qty: c.qty, revenue: c.revenue, discount: c.discount, commission: c.commission }
    }),
    recipeHref: d.recipeId ? `/dashboard/recipes/${d.recipeId}` : null,
  })
}

function behindOf(d: ItemData): ItemBehind {
  const rows: ItemBehindRow[] = [
    {
      key: "recipe",
      title: d.name,
      detail: d.mapped ? "Recipe · mapped to this item" : "No recipe is mapped to this item",
      mapped: d.mapped,
    },
    ...d.modifiers.map((m) => ({
      key: `mod-${m.name}`,
      title: m.name,
      detail:
        `Modifier · ${count(m.qty)} sold · ` +
        (m.revenue > 0 ? money(m.revenue / m.qty, { cents: true }) : "free"),
      mapped: m.mapped,
    })),
  ]

  const unmapped = d.modifiers.filter((m) => !m.mapped)
  return {
    rows,
    otterItemName: d.name,
    mapped: d.mapped,
    recipes: d.recipes,
    /*
     * ONE LINK, NOT TWO. The primary used to read "Map N of these modifiers"
     * or "Open the recipe" and both went to `/dashboard/recipes`, mapping
     * nothing. The primary slot is now a real control that writes the mapping
     * (see the client's `BehindMapper`), so the only action left to link is
     * the way back. `unmapped` is still counted, because the note says how
     * many modifiers are unmapped even though mapping one needs a SKU this
     * page does not carry.
     */
    actions: [{ label: "Back to the catalog", href: "/dashboard/menu/catalog" }],
    unmappedModifiers: unmapped.length,
    meta:
      d.modifiers.length === 0
        ? "the recipe · no modifiers sold with it"
        : `recipe and ${plural(d.modifiers.length, "modifier")}`,
  }
}

export function getMenuItemSectionPromises(
  input: MenuItemInput,
): StreamedSections<MenuItemSections> {
  // An item that did not sell in this window is "empty", not "failed": the
  // page turns an empty headline into its 404, and a throw here printed five
  // "did not load" boxes on a page that should not exist.
  const dataP = classify<ItemData | null>(() => loadItem(input), {
    retryAction: "retryMenuItem",
    isEmpty: (d) => d === null || d.qty === 0,
    emptyReason: "no_match",
  }).then((sd) => mapReady(sd, (d) => d as ItemData))

  return {
    plain: guardSection(dataP.then((sd) => mapReady(sd, plainOf)), "retryMenuItem"),
    headline: guardSection(dataP.then((sd) => mapReady(sd, headlineOf)), "retryMenuItem"),
    series: guardSection(dataP.then((sd) => mapReady(sd, seriesOf)), "retryMenuItem"),
    channels: guardSection(dataP.then((sd) => mapReady(sd, channelsOf)), "retryMenuItem"),
    behind: guardSection(dataP.then((sd) => mapReady(sd, behindOf)), "retryMenuItem"),
  }
}

export async function getMenuItemSections(
  input: MenuItemInput,
): Promise<MenuItemSections> {
  return awaitSections(getMenuItemSectionPromises(input))
}
