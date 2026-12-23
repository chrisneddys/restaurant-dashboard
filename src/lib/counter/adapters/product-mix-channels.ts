import { Prisma } from "@/generated/prisma/client"
import { prisma } from "@/lib/prisma"
import { getScopedStores } from "@/lib/account-stores"
import { isOperational } from "@/lib/store-lifecycle"
import { businessWallClock } from "@/lib/counter/business-date"
import { CANCELED_STATUS } from "@/lib/counter/bought-vs-sold"
import {
  CHANNEL_OF_PLATFORM,
  COMBO_DRINK_HEADER,
  SALES_CHANNELS,
  TURNOVER_HOURS,
  UNIT_KINDS,
  UNIT_LABEL,
  countChannelWeeks,
  weekWindow,
  type ChannelRows,
  type SalesChannel,
  type UnitWeek,
} from "@/lib/counter/channel-units"
import { PLATFORM_LABEL } from "@/lib/counter/channels"
import { count, money } from "@/lib/counter/format"
import { savedRangeRead, savedSpan } from "@/lib/counter/adapters/saved-range-read"
import { classify, guardSection, type StreamedSections } from "@/lib/counter/adapters/types"
import { mapReady, type SectionData } from "@/lib/counter/section-data"
import { loadItemMappings } from "@/lib/inventory/store-inventory-context"

/**
 * Product mix > By channel (issue #422): sliders, fries, drinks, shakes and
 * grilled cheeses by Restaurant, Uber and DoorDash, for the last 8 full weeks.
 * The counting rules are the owner's and live in `channel-units.ts`.
 *
 * The page's own dates do not apply here: the question is always about a
 * week, so one load covers all 8 and the reader's tap picks among them
 * without another query. Every tab of the page renders on every visit, so the
 * load is saved per span (`savedRangeRead`).
 *
 * What each platform PAID OUT is not in the app, so nothing here says or
 * estimates it.
 */

export interface ChannelCells {
  restaurant: string
  uber: string
  doordash: string
  total: string
}

export interface ChannelWeek {
  key: string
  /** "11/23" */
  label: string
  /** "Nov 23 to Nov 29" */
  span: string
  sentence: string
  rows: Array<{ key: string; label: string } & ChannelCells>
  /** Items sold with no recipe linked, in words; null when there are none. */
  unlinked: string | null
}

export interface ChannelBars {
  key: SalesChannel
  name: string
  weeks: Array<{ key: string; label: string; value: number; top: string; ariaLabel: string }>
}

export interface MixChannels {
  names: Record<SalesChannel, string>
  /** Oldest first; the last one is the one to open on. */
  weeks: ChannelWeek[]
  bars: ChannelBars[]
}

export interface MixChannelSections {
  channels: SectionData<MixChannels>
}

interface Input {
  storeId: string | null
  accountId: string
  /** For tests; now otherwise. */
  now?: Date
}

interface Loaded {
  weeks: UnitWeek[]
  emptyBecause: "no_stores" | "pre_open" | null
}

/** `restaurant` is the register and the own website together. */
const MIX_CHANNEL_NAME: Record<SalesChannel, string> = {
  restaurant: `${PLATFORM_LABEL["css-pos"]} and ${PLATFORM_LABEL["bnm-web"].toLowerCase()}`,
  uber: PLATFORM_LABEL.ubereats,
  doordash: PLATFORM_LABEL.doordash,
}
/** Mid-sentence. */
const SAID: Record<SalesChannel, string> = { ...MIX_CHANNEL_NAME, restaurant: "in-house and own web" }

async function loadRows(accountId: string, storeIds: string[], from: Date, to: Date): Promise<ChannelRows> {
  const orders = Prisma.sql`
    "OtterOrder" o
    JOIN "Store" s ON s.id = o."storeId" AND s."accountId" = ${accountId}`
  const inScope = Prisma.sql`
    o."storeId" IN (${Prisma.join(storeIds)})
    AND o.platform IN (${Prisma.join(Object.keys(CHANNEL_OF_PLATFORM))})
    AND o."referenceTimeLocal" >= ${from}
    AND o."referenceTimeLocal" < ${to}
    AND o."orderStatus" IS DISTINCT FROM ${CANCELED_STATUS}`
  const week = Prisma.sql`to_char(date_trunc('week', o."referenceTimeLocal" - make_interval(hours => ${TURNOVER_HOURS}::int)), 'YYYY-MM-DD')`

  const [items, comboDrinks, sales, mappings, recipes] = await Promise.all([
    prisma.$queryRaw<ChannelRows["items"]>`
      SELECT ${week} AS week, o."storeId" AS "storeId", o.platform, i.name, SUM(i.quantity)::float8 AS qty
      FROM ${orders} JOIN "OtterOrderItem" i ON i."orderId" = o.id
      WHERE ${inScope}
      GROUP BY 1, 2, 3, 4`,
    prisma.$queryRaw<ChannelRows["comboDrinks"]>`
      SELECT ${week} AS week, o.platform, (d.name ILIKE '%shake%') AS shake, SUM(d.quantity * i.quantity)::float8 AS qty
      FROM ${orders}
      JOIN "OtterOrderItem" i ON i."orderId" = o.id
      JOIN "OtterOrderSubItem" d ON d."orderItemId" = i.id
      WHERE ${inScope} AND d."subHeader" = ${COMBO_DRINK_HEADER}
      GROUP BY 1, 2, 3`,
    prisma.$queryRaw<ChannelRows["sales"]>`
      SELECT ${week} AS week, o.platform, SUM(o.subtotal)::float8 AS amount
      FROM ${orders}
      WHERE ${inScope}
      GROUP BY 1, 2`,
    loadItemMappings(accountId, storeIds),
    prisma.recipe.findMany({
      where: { accountId },
      select: {
        id: true,
        itemName: true,
        category: true,
        ingredients: {
          where: { componentRecipeId: { not: null } },
          select: { componentRecipeId: true, quantity: true },
        },
      },
    }),
  ])
  return {
    items,
    comboDrinks,
    sales,
    mappings,
    recipes: recipes.map((r) => ({
      id: r.id,
      itemName: r.itemName,
      category: r.category,
      parts: r.ingredients.flatMap((p) =>
        p.componentRecipeId === null ? [] : [{ recipeId: p.componentRecipeId, quantity: p.quantity }],
      ),
    })),
  }
}

async function load({ storeId, accountId, now = new Date() }: Input): Promise<Loaded> {
  const stores = await getScopedStores(accountId, storeId)
  if (stores.length === 0) return { weeks: [], emptyBecause: "no_stores" }
  const storeIds = stores.map((s) => s.id).sort()
  const { keys, from, to } = weekWindow(businessWallClock(now))
  const weeks = await savedRangeRead(
    "mixchannels:v1",
    { accountId, storeIds, from: keys[0] },
    savedSpan(from, to),
    async () => countChannelWeeks(keys, await loadRows(accountId, storeIds, from, to)),
  )
  return { weeks, emptyBecause: stores.some(isOperational) ? null : "pre_open" }
}

const sum = (by: Record<SalesChannel, number>) => SALES_CHANNELS.reduce((s, c) => s + by[c], 0)
const isEmptyWeek = (w: UnitWeek) =>
  sum(w.sales) === 0 && SALES_CHANNELS.every((c) => UNIT_KINDS.every((k) => w.units[c][k] === 0))

/** The channel with the most, or null when nobody sold any or two tie. */
function leader(by: Record<SalesChannel, number>): SalesChannel | null {
  const [first, second] = [...SALES_CHANNELS].sort((a, b) => by[b] - by[a])
  return by[first] > 0 && by[first] !== by[second] ? first : null
}

const MONTH_DAY = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" })

function spanOf(key: string): string {
  const monday = new Date(`${key}T00:00:00.000Z`)
  const sunday = new Date(monday.getTime() + 6 * 86_400_000)
  return `${MONTH_DAY.format(monday)} to ${MONTH_DAY.format(sunday)}`
}

const barLabel = (key: string) => `${Number(key.slice(5, 7))}/${Number(key.slice(8, 10))}`

function sentenceOf(w: UnitWeek): string {
  if (isEmptyWeek(w)) return `No orders came in from ${spanOf(w.key)}.`
  const sliders = {
    restaurant: w.units.restaurant.sliders,
    uber: w.units.uber.sliders,
    doordash: w.units.doordash.sliders,
  }
  const most = leader(sliders)
  const richest = leader(w.sales)
  const opening = most
    ? `From ${spanOf(w.key)}, ${SAID[most]} sold the most sliders: ${count(sliders[most])} of ${count(sum(sliders))}.`
    : `From ${spanOf(w.key)}, ${count(sum(sliders))} sliders were sold.`
  if (!richest) return opening
  const amount = money(w.sales[richest])
  if (richest === most) return `${opening} It also had the most menu sales, ${amount}.`
  const who = SAID[richest]
  return `${opening} ${who[0].toUpperCase()}${who.slice(1)} had the most menu sales, ${amount}.`
}

function weekOf(w: UnitWeek): ChannelWeek {
  const cells = (by: Record<SalesChannel, number>, say: (v: number) => string): ChannelCells => ({
    restaurant: say(by.restaurant),
    uber: say(by.uber),
    doordash: say(by.doordash),
    total: say(sum(by)),
  })
  return {
    key: w.key,
    label: barLabel(w.key),
    span: spanOf(w.key),
    sentence: sentenceOf(w),
    rows: [
      ...UNIT_KINDS.map((k) => ({
        key: k,
        label: UNIT_LABEL[k],
        ...cells(
          { restaurant: w.units.restaurant[k], uber: w.units.uber[k], doordash: w.units.doordash[k] },
          (v) => count(Math.round(v)),
        ),
      })),
      { key: "sales", label: "Menu sales", ...cells(w.sales, (v) => money(v)) },
    ],
    unlinked:
      w.unlinked > 0
        ? `${count(Math.round(w.unlinked))} ${Math.round(w.unlinked) === 1 ? "item has" : "items have"} no recipe linked, so ${Math.round(w.unlinked) === 1 ? "it is" : "they are"} not counted here.`
        : null,
  }
}

export function channelsOf(weeks: UnitWeek[]): MixChannels {
  return {
    names: MIX_CHANNEL_NAME,
    weeks: weeks.map(weekOf),
    bars: SALES_CHANNELS.map((c) => ({
      key: c,
      name: MIX_CHANNEL_NAME[c],
      weeks: weeks.map((w) => {
        const sliders = Math.round(w.units[c].sliders)
        return {
          key: w.key,
          label: barLabel(w.key),
          value: sliders,
          top: sliders > 0 ? count(sliders) : "",
          ariaLabel: `${MIX_CHANNEL_NAME[c]}, ${spanOf(w.key)}, ${count(sliders)} sliders`,
        }
      }),
    })),
  }
}

export function getMixChannelSectionPromises(input: Input): StreamedSections<MixChannelSections> {
  const dataP = classify(() => load(input), {
    retryAction: "retryProductMix",
    isEmpty: (d) => d.weeks.every(isEmptyWeek),
    emptyReason: (d) => d.emptyBecause ?? "no_match",
  })
  return {
    channels: guardSection(dataP.then((sd) => mapReady(sd, (d) => channelsOf(d.weeks))), "retryProductMix"),
  }
}
