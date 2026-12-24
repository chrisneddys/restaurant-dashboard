import { getAccountStores } from "@/lib/account-stores"
import { shortStoreName } from "@/lib/checks/names"
import { platformsForChannels } from "@/lib/counter/adapters/orders"
import { loadDayOrders } from "@/lib/counter/adapters/day-orders-read"
import { classify, guardSection, type StreamedSections } from "@/lib/counter/adapters/types"
import { platformLabel, type ChannelId } from "@/lib/counter/channels"
import {
  dayOrderRow, discountsOf, hoursOf, itemNames, narrowedSentence, narrowOrders, salesOf,
  type DayOrderRow, type HourCount, type OrderNarrowing,
} from "@/lib/counter/day-orders"
import { money } from "@/lib/counter/format"
import type { SectionData } from "@/lib/counter/section-data"

/** Orders, narrowed to an hour, an item or the discounted ones. One read of the day; every figure is a slice of it. */

export type NarrowedOrders = {
  sentence: string
  shown: number
  ofAll: number
  discounts: string
  sales: string
  /** The day's hours, counted under every filter but the hour itself. */
  hours: HourCount[]
  items: string[]
  rows: DayOrderRow[]
}
export type NarrowedOrdersSections = { narrowed: SectionData<NarrowedOrders> }

export function getNarrowedOrdersSectionPromises(input: {
  accountId: string
  storeId: string | null
  day: string
  narrow: { hour: number | null; discounted: boolean; item: string | null }
  channels: ChannelId[]
}): StreamedSections<NarrowedOrdersSections> {
  return {
    narrowed: guardSection(
      classify(async () => {
        const [all, stores] = await Promise.all([
          loadDayOrders(input.accountId, input.storeId, input.day, true),
          getAccountStores(input.accountId),
        ])
        const by: OrderNarrowing = { ...input.narrow, platforms: platformsForChannels(input.channels) }
        const shown = narrowOrders(all, by)
        const names = new Map(stores.map((s) => [s.id, shortStoreName(s.name)]))
        return {
          sentence: narrowedSentence(all, by),
          shown: shown.length,
          ofAll: all.length,
          discounts: money(discountsOf(shown), { cents: true }),
          sales: money(salesOf(shown), { cents: true }),
          hours: hoursOf(narrowOrders(all, { ...by, hour: null })),
          items: itemNames(all),
          rows: shown.map((o) => dayOrderRow(o, { platform: platformLabel, store: input.storeId === null ? (names.get(o.storeId) ?? null) : null })),
        }
      }, { retryAction: "retryOrders" }),
      "retryOrders",
    ),
  }
}

