/**
 * The Orders adapter's contract.
 *
 * Five things these tests exist to catch, and every one of them is a figure
 * that would look plausible on the page while being wrong:
 *
 * 1. **A total row that does not add up its own column.** The items table's
 *    total is the sum of the rows drawn above it. Reading `OtterOrder.total`
 *    instead prints a figure that disagrees with the lines a reader is
 *    looking at — the exact defect the cascade discipline exists to prevent.
 * 2. **A margin printed on a comped line.** `(keep − cost) / keep` with a
 *    zero `keep` is a division by zero; `Infinity%` or `NaN%` on a table cell
 *    is worse than an em dash.
 * 3. **Tax subtracted.** The prototype drew tax as an operation and then did
 *    not apply it (its own comment at line 6600 records the repair). Tax is
 *    stated in prose and is never a `MathRow`.
 * 4. **An empty queue drawn as a queue.** "Needs you" with nothing in it is a
 *    section with no content, not a list of length zero.
 * 5. **A meter under a figure nothing published a target for** (ruling O-R2),
 *    and **`$0.00` of commission on an in-house order**, which is the same lie
 *    `channel-mix.ts` refuses to tell about Grubhub.
 */
import { describe, it, expect, vi } from "vitest"

// Both actions import `@/lib/prisma` at module load, which throws without a
// DATABASE_URL — the same reason the adapters take their data as arguments.
vi.mock("@/app/actions/order-actions", () => ({
  getOrdersList: vi.fn(),
  getOrderDetail: vi.fn(),
  getOrderDetailWithStoreId: vi.fn(),
}))
vi.mock("@/app/actions/hourly-orders-actions", () => ({
  getHourlyPatternsForRange: vi.fn(),
}))
vi.mock("@/lib/recipe-cost-batch", () => ({ batchRecipeCosts: vi.fn() }))
vi.mock("@/lib/prisma", () => ({ prisma: {} }))

import type { OrderDetail, OrderListResponse } from "@/app/actions/order-actions"
import type { HourlyOrderPoint, OrderPatternsHourlyComparison } from "@/types/analytics"
import { resolveLineCosts, type LineCost } from "@/lib/counter/order-costs"
import { comparisonContext, type ComparisonContext } from "@/lib/counter/comparison"
import { hasData } from "@/lib/counter/section-data"
import { ticketOf } from "@/lib/counter/order-signs"
import { getOrdersList } from "@/app/actions/order-actions"
import { getHourlyPatternsForRange } from "@/app/actions/hourly-orders-actions"
import {
  buildNeedsYou,
  buildOrderHead,
  buildOrderItems,
  buildOrderKeep,
  buildOrderPlatform,
  buildOrderStrip,
  buildOrderTimeline,
  buildOrdersByHour,
  buildOrdersList,
  buildOrdersStrip,
  buildRecipeBySku,
  commissionRateOf,
  flattenOrderLines,
  getOrdersSections,
  loadComparisonOrders,
  platformsForChannels,
  type OrderLine,
} from "@/lib/counter/adapters/orders"

/* ── Fixtures ─────────────────────────────────────────────────────────── */

const DASH = "—"

/**
 * 9:32pm on Aug 21 2026, as `referenceTimeLocal` actually holds it: the STORE's
 * wall clock encoded as a UTC instant. Read with `getUTCHours`, it is 9:32pm
 * in Hollywood; read with `getHours` it is 9:32pm wherever the server happens
 * to be, which is the monitoring bug this project has already shipped once.
 */
const PLACED = new Date(Date.UTC(2026, 7, 21, 21, 32, 4))

/**
 * A one-day window, which is what these fixtures' rows are all inside.
 *
 * `buildOrdersList` reads the range for one decision only: whether the time
 * column carries a date in front of the clock. At one day it does not, which
 * is what every assertion below about `row.time` expects.
 */
const ONE_DAY = { start: new Date("2026-08-21T00:00:00Z"), end: new Date("2026-08-21T00:00:00Z") }

function listRow(over: Partial<OrderListResponse["rows"][number]> = {}) {
  return {
    id: "o1",
    otterOrderId: "OTTER-1",
    externalDisplayId: "4821",
    storeId: "st1",
    storeName: "Hollywood",
    platform: "doordash",
    referenceTimeLocal: PLACED,
    fulfillmentMode: "DELIVERY",
    orderStatus: "COMPLETED",
    customerName: "Sam",
    itemCount: 3,
    subtotal: 36.65,
    tax: 3.3,
    tip: 0,
    discount: 0,
    total: 39.95,
    detailsFetched: true,
    // NEGATIVE, as the column is actually stored — see
    // `src/lib/counter/order-signs.ts`. Every fixture here used a positive
    // commission until 2026-08-26, which is a shape the database has 0 rows of,
    // and that is why `ticket − commission` passed review.
    commission: -9.16,
    ...over,
  }
}

function listResponse(over: Partial<OrderListResponse> = {}): OrderListResponse {
  return {
    rows: [listRow()],
    nextCursor: null,
    platforms: ["css-pos", "doordash", "ubereats"],
    totalCount: 187,
    undrainedCount: 0,
    totals: {
      orders: 187,
      netSales: 4_812.5,
      commission: 684,
      commissionRecorded: 0,
      commissionEstimated: 0,
      thirdPartyEstimatedCount: 0,
      thirdPartyUnknownCount: 0,
      thirdPartyNetSales: 2_935.6,
      thirdPartyCount: 96,
      thirdPartyWithFees: 96,
    },
    ...over,
  }
}

const noComparison: ComparisonContext = comparisonContext("none", null)

function order(over: Partial<OrderDetail> = {}): OrderDetail {
  return {
    id: "o1",
    otterOrderId: "OTTER-1",
    externalDisplayId: "4821",
    storeName: "Hollywood",
    platform: "doordash",
    referenceTimeLocal: PLACED,
    fulfillmentMode: "DELIVERY",
    orderStatus: "COMPLETED",
    acceptanceStatus: "ACCEPTED",
    customerName: "Sam",
    subtotal: 20.75,
    tax: 1.87,
    tip: 0,
    commission: -5.19,
    discount: 0,
    total: 22.62,
    detailsFetchedAt: new Date(Date.UTC(2026, 7, 21, 23, 2, 0)),
    syncedAt: new Date(Date.UTC(2026, 7, 21, 23, 2, 0)),
    items: [
      {
        id: "i1",
        skuId: "SKU-SLIDER",
        name: "Double Slider",
        quantity: 1,
        price: 12.0,
        subItems: [
          {
            id: "s1",
            skuId: "SKU-ONION",
            name: "Add Grilled Onion",
            quantity: 1,
            price: 0.75,
            subHeader: "Extras",
          },
        ],
      },
      { id: "i2", skuId: "SKU-FRIES", name: "Cheese Fries", quantity: 1, price: 8.0, subItems: [] },
    ],
    ...over,
  }
}

/** The lines of `order()`, costed: the slider and the fries priced, the modifier not. */
function costsFor(o: OrderDetail, opts: { commissionRate?: number } = {}): LineCost[] {
  const lines = flattenOrderLines(o)
  const rate = opts.commissionRate ?? commissionRateOf(o)
  return resolveLineCosts({
    lines,
    recipeBySku: new Map([
      ["SKU-SLIDER", "r-slider"],
      ["SKU-FRIES", "r-fries"],
    ]),
    costByRecipe: new Map([
      ["r-slider", { totalCost: 3.1, partial: false }],
      ["r-fries", { totalCost: 1.4, partial: false }],
    ]),
    commissionRate: rate,
    ticket: ticketOf(o),
  })
}

/** A number back out of a formatted money string, for a sum assertion. */
function cash(s: string): number {
  const negative = s.startsWith("(") || s.startsWith("−")
  const n = Number(s.replace(/[()$,−]/g, ""))
  return negative ? -n : n
}

/* ── The orders list ──────────────────────────────────────────────────── */

describe("buildOrdersStrip", () => {
  it("draws the prototype's five cells and judges none of them (ruling O-R2)", () => {
    const cells = buildOrdersStrip(listResponse(), null, noComparison)

    expect(cells).toHaveLength(5)
    expect(cells.map((c) => c.label)).toEqual([
      "Orders",
      "Sales, before refunds",
      "Average order",
      "App fees",
      "Missing their items",
    ])
    // Nothing in this schema publishes a per-order target, a fee ceiling or a
    // ticket floor. A reference here would be a meter built from a constant.
    for (const cell of cells) expect(cell.reference).toBeUndefined()
  })

  it("reads its figures off the whole matched range, never off the returned page", () => {
    // One row on the page, 187 matched. A strip that summed `rows` would say 1.
    const cells = buildOrdersStrip(listResponse(), null, noComparison)
    expect(cells[0].value).toBe("187")
    expect(cells[1].value).toBe("$4,813")
    // 4812.50 / 187
    expect(cells[2].value).toBe("$25.74")
  })

  it("states the fee cell as a share of third-party sales, and the drain as a count", () => {
    const cells = buildOrdersStrip(listResponse(), null, noComparison)
    expect(cells[3].value).toBe("$684")
    // 684 / 2935.60
    expect(cells[3].delta).toBe("23.3% of app sales")
    expect(cells[4].value).toBe("0")
    expect(cells[4].delta).toBe("every order has its items")

    const pending = buildOrdersStrip(
      listResponse({ undrainedCount: 12 }),
      null,
      noComparison,
    )
    expect(pending[4].value).toBe("12")
    expect(pending[4].delta).toBe("12 orders still loading")
  })

  it("compares against the comparison range when there is one", () => {
    const cmp = comparisonContext("prev", null)
    const on: ComparisonContext = { ...cmp, on: true }
    const cells = buildOrdersStrip(
      listResponse(),
      listResponse({
        totalCount: 170,
        totals: {
          orders: 170,
          netSales: 4_400,
          commission: 600,
          commissionRecorded: 600,
          commissionEstimated: 0,
          thirdPartyEstimatedCount: 0,
          thirdPartyUnknownCount: 0,
          thirdPartyNetSales: 2_700,
          thirdPartyCount: 88,
          thirdPartyWithFees: 88,
        },
      }),
      on,
    )
    expect(cells[0].delta).toBe("▲ 10.0% vs the prior period")
    expect(cells[1].delta).toBe("▲ 9.4% vs the prior period")
  })
})

describe("buildOrdersList", () => {
  it("prints the fee of an in-house order as an em dash, not $0.00", () => {
    const list = buildOrdersList(
      listResponse({
        rows: [
          listRow({ id: "h1", platform: "css-pos", commission: 0, subtotal: 14.2 }),
          listRow({ id: "d1", platform: "doordash", commission: -3.55, subtotal: 14.2 }),
        ],
      }),
      { search: "", channels: [], range: ONE_DAY },
    )

    expect(list.rows[0].fees).toBe(DASH)
    expect(list.rows[0].channel.label).toBe("In-house")
    // The channel that DID take a share still states what it took.
    expect(list.rows[1].fees).toBe("$3.55")
  })

  it("reads the clock off the store's own wall time, not the server's", () => {
    const list = buildOrdersList(listResponse(), { search: "", channels: [], range: ONE_DAY })
    expect(list.rows[0].time).toBe("9:32pm")
    expect(list.rows[0].id).toBe("#4821")
    expect(list.rows[0].href).toBe("/dashboard/orders/o1")
  })

  it("counts what is shown of what matched, and offers one toggle per CHANNEL", () => {
    // Per channel, not per raw slug: `css-pos` and `bnm-web` are both the
    // house channel, so "In-house" cannot be said with a slug toggle at all.
    const list = buildOrdersList(listResponse(), { search: "", channels: ["house"], range: ONE_DAY })
    expect(list.count).toBe("1 of 187")
    expect(list.toggles.map((t) => t.id)).toEqual([
      "house",
      "doordash",
      "ubereats",
      "grubhub",
    ])
    expect(list.toggles.map((t) => t.label)).toEqual([
      "In-house",
      "DoorDash",
      "Uber Eats",
      "Grubhub",
    ])
    expect(list.toggles.map((t) => t.pressed)).toEqual([true, false, false, false])
    // A BARE custom-property name — `Filters` writes the `var(...)` itself.
    expect(list.toggles[0].tint).toBe("--ch-house")
    expect(list.toggles[1].tint).toBe("--ch-dd")
  })

  it("expands a selected channel to every raw slug behind it", () => {
    expect(platformsForChannels(["house"])).toEqual(["css-pos", "bnm-web", "d2c-eater-website"])
    expect(platformsForChannels(["house", "grubhub"])).toEqual([
      "css-pos",
      "bnm-web",
      "d2c-eater-website",
      "grubhub",
    ])
    // No channel selected is not "no channel matches" — it is every channel.
    expect(platformsForChannels([])).toEqual([])
  })
})

describe("buildOrdersByHour", () => {
  /** 24 hours whose baseline weeks disagree — min h, max h + 5. */
  function hours(
    over: (h: number) => Partial<HourlyOrderPoint> = () => ({}),
  ): HourlyOrderPoint[] {
    return Array.from({ length: 24 }, (_, h) => ({
      hour: h,
      label: `${h}`,
      orderCount: h,
      totalSales: h * 20,
      avgOrderCount: h * 0.9,
      avgTotalSales: h * 18,
      groupOrderCounts: [h + 2, h, h + 5],
      ...over(h),
    }))
  }

  const cmp = { weekdayLabel: "Fri" } as OrderPatternsHourlyComparison
  // 2026-08-21 is a Friday; 2026-08-20 a Thursday.
  const friday = { start: new Date(2026, 7, 21), end: new Date(2026, 7, 21) }

  it("names the band from the range's own weekday and never hardcodes one", () => {
    expect(buildOrdersByHour(hours(), cmp, friday).meta).toBe(
      "shaded: the last four Fridays",
    )
    expect(
      buildOrdersByHour(hours(), cmp, {
        start: new Date(2026, 7, 20),
        end: new Date(2026, 7, 20),
      }).meta,
    ).toBe("shaded: the last four Thursdays")

    expect(buildOrdersByHour(hours(), cmp, friday).chart.type).toBe("bars")
    expect(buildOrdersByHour(hours(), cmp, friday).chart.series[0].data).toHaveLength(24)
  })

  it("draws the band from each baseline week's own count for that hour", () => {
    const spec = buildOrdersByHour(hours(), cmp, friday)
    // ONE series. A dashed baseline line beside a band is an EXTRA landmark,
    // and the prototype draws a band alone.
    expect(spec.chart.series).toHaveLength(1)
    expect(spec.chart.series[0].name).toBe("Orders")
    expect(spec.chart.band?.lo).toHaveLength(24)
    expect(spec.chart.band?.lo[10]).toBe(10)
    expect(spec.chart.band?.hi[10]).toBe(15)
    // Nothing to read one series against, so no legend and no reference.
    expect(spec.chart.legend).toBe(false)
    expect(spec.chart.vs).toBeNull()
  })

  it("leaves the band open at an hour no baseline week has data for", () => {
    const spec = buildOrdersByHour(
      hours((h) => (h === 3 ? { groupOrderCounts: [] } : {})),
      cmp,
      friday,
    )
    // A hole, not a floor of zero: nothing is known about 3 AM.
    expect(spec.chart.band?.lo[3]).toBeNull()
    expect(spec.chart.band?.hi[3]).toBeNull()
    expect(spec.chart.band?.lo[4]).toBe(4)
    expect(spec.chart.band?.hi[4]).toBe(9)
  })

  it("draws no band at all when no hour has a baseline week behind it", () => {
    const spec = buildOrdersByHour(
      hours(() => ({ groupOrderCounts: [], avgOrderCount: 0 })),
      cmp,
      friday,
    )
    expect(spec.chart.band).toBeUndefined()
    expect(spec.meta).toBe("not enough history to show a usual")
  })

  it("draws nothing to compare against when there is no comparison at all", () => {
    const spec = buildOrdersByHour(hours(), null, {
      start: new Date(2026, 7, 17),
      end: new Date(2026, 7, 23),
    })
    expect(spec.chart.series).toHaveLength(1)
    expect(spec.chart.band).toBeUndefined()
    expect(spec.meta).toBe("not enough history to show a usual")
  })
})

describe("getOrdersSections — the channel filter reaching the action", () => {
  it("asks for every raw slug behind the selected channels", async () => {
    vi.mocked(getOrdersList).mockResolvedValue(listResponse())
    vi.mocked(getHourlyPatternsForRange).mockResolvedValue(null)

    await getOrdersSections({
      accountId: "acct-1",
      range: { start: new Date(2026, 7, 21), end: new Date(2026, 7, 21) },
      storeId: null,
      channels: ["house"],
    })

    const filters = vi.mocked(getOrdersList).mock.calls[0][0]
    expect(filters?.platforms).toEqual(["css-pos", "bnm-web", "d2c-eater-website"])
  })
})

/* ── One order ────────────────────────────────────────────────────────── */

describe("flattenOrderLines", () => {
  it("puts each modifier directly under the item that carries it", () => {
    const lines = flattenOrderLines(order())
    expect(lines.map((l) => l.name)).toEqual([
      "Double Slider",
      "Add Grilled Onion",
      "Cheese Fries",
    ])
    expect(lines.map((l) => l.modifier)).toEqual([false, true, false])
  })
})

describe("flattenOrderLines on a delivery pack", () => {
  it("gives a pack topping one use per slider and leaves its quantity alone", () => {
    const o = order()
    o.items = [
      {
        ...o.items[0],
        name: "The Triple Pack",
        subItems: [
          { ...o.items[0].subItems[0], name: "Add Sauce", quantity: 1, subHeader: "Add Toppings (Meat & Cheese Base)" },
          { ...o.items[0].subItems[0], id: "s-loaded", name: "Loaded", quantity: 1, subHeader: "Upgrade Your Fries" },
        ],
      },
    ]
    const subs = flattenOrderLines(o).filter((l) => l.modifier)
    expect(subs.map((l) => [l.name, l.quantity, l.uses])).toEqual([
      ["Add Sauce", 1, 3],
      ["Loaded", 1, 1],
    ])
  })

  it("counts an ordinary item's add-on once per one of the item", () => {
    const o = order()
    const [, one] = flattenOrderLines(o)
    expect(one.uses).toBe(one.quantity * o.items[0].quantity)

    o.items = [{ ...o.items[0], name: "The Family Box", quantity: 2 }, ...o.items.slice(1)]
    o.items[0].subItems = [{ ...o.items[0].subItems[0], name: "Add Sauce", quantity: 1, subHeader: null }]
    const [, sauce] = flattenOrderLines(o)
    expect(sauce.uses).toBe(8) // two boxes, four sliders each
  })
})

describe("buildRecipeBySku", () => {
  it("falls back to the item NAME when OtterItemMapping.skuId is null", () => {
    const lines: OrderLine[] = flattenOrderLines(order())

    const map = buildRecipeBySku(
      lines,
      [
        // A legacy row: mapped before Otter SKUs were stored, so it identifies
        // its item by name alone.
        { skuId: null, otterItemName: "Double Slider", recipeId: "r-slider" },
        { skuId: "SKU-FRIES", otterItemName: "Cheese Fries", recipeId: "r-fries" },
      ],
      [{ skuId: "SKU-ONION", recipeId: "r-onion" }],
    )

    expect(map.get("SKU-SLIDER")).toBe("r-slider")
    expect(map.get("SKU-FRIES")).toBe("r-fries")
    expect(map.get("SKU-ONION")).toBe("r-onion")
  })

  it("prefers a sku match over a name match when both exist", () => {
    const lines: OrderLine[] = flattenOrderLines(order())
    const map = buildRecipeBySku(
      lines,
      [
        { skuId: "SKU-SLIDER", otterItemName: "Double Slider (2026)", recipeId: "r-new" },
        { skuId: null, otterItemName: "Double Slider", recipeId: "r-legacy" },
      ],
      [],
    )
    expect(map.get("SKU-SLIDER")).toBe("r-new")
  })

  it("leaves a line with neither match out of the map entirely", () => {
    const map = buildRecipeBySku(flattenOrderLines(order()), [], [])
    expect(map.size).toBe(0)
  })
})

describe("buildOrderItems", () => {
  it("totals the rows drawn above it, not the order's own total column", () => {
    // The lines say 20.75; the order's `total` column says 39.95 (it carries
    // tax, and on a real order it can simply disagree). The table has to add
    // up the column a reader can see.
    const o = order()
    const items = buildOrderItems(o, costsFor(o))

    expect(items.rows).toHaveLength(3)
    const drawn = items.rows.reduce((t, r) => t + cash(r.price), 0)
    expect(cash(items.total.price)).toBeCloseTo(drawn, 2)
    expect(cash(items.total.price)).toBeCloseTo(20.75, 2)
    expect(items.total.price).not.toBe("$22.62")
  })

  it("still totals its own lines when the order's column is a cent out", () => {
    const o = order({ total: 20.76, subtotal: 20.76 })
    const items = buildOrderItems(o, costsFor(o))
    expect(cash(items.total.price)).toBeCloseTo(20.75, 2)
  })

  it("totals the keep and the food cost the same way", () => {
    const o = order()
    const items = buildOrderItems(o, costsFor(o))
    const keep = items.rows.reduce((t, r) => t + cash(r.keep), 0)
    expect(cash(items.total.keep)).toBeCloseTo(keep, 2)
    // Only the two mapped lines have a cost: 3.10 + 1.40.
    expect(cash(items.total.cost)).toBeCloseTo(4.5, 2)
  })

  it("prints no margin when keep is zero", () => {
    const o = order({
      items: [
        { id: "i1", skuId: "SKU-SLIDER", name: "Comped Slider", quantity: 1, price: 0, subItems: [] },
      ],
    })
    const costs = resolveLineCosts({
      lines: flattenOrderLines(o),
      recipeBySku: new Map([["SKU-SLIDER", "r-slider"]]),
      costByRecipe: new Map([["r-slider", { totalCost: 3.1, partial: false }]]),
      commissionRate: 0,
      ticket: ticketOf(o),
    })
    const items = buildOrderItems(o, costs)

    expect(items.rows[0].keep).toBe("$0.00")
    expect(items.rows[0].margin).toBe(DASH)
    // And the total row divides by the same zero.
    expect(items.total.margin).toBe(DASH)
  })

  it("marks an uncosted line rather than pricing it at zero", () => {
    const o = order()
    const items = buildOrderItems(o, costsFor(o))
    const modifier = items.rows[1]
    expect(modifier.modifier).toBe(true)
    expect(modifier.uncosted).toBe(true)
    expect(modifier.cost).toBe("no food cost")
    expect(modifier.margin).toBe(DASH)
  })

  it("says so when the line detail has not been drained", () => {
    const o = order({ items: [], detailsFetchedAt: null })
    const items = buildOrderItems(o, [])
    expect(items.rows).toHaveLength(0)
    expect(items.meta).toBe("items not loaded yet")
  })
})

describe("buildOrderKeep", () => {
  it("states the tax and never subtracts it", () => {
    const o = order()
    const keep = buildOrderKeep(o, costsFor(o))

    for (const row of keep.rows) {
      expect(row.label.toLowerCase()).not.toContain("tax")
      expect(row.key).not.toBe("tax")
    }
    expect(keep.note).toContain("$1.87")
    expect(keep.note).toContain("not in any figure above")
  })

  it("draws the chain the prototype draws, in its order", () => {
    const o = order()
    const keep = buildOrderKeep(o, costsFor(o))
    expect(keep.rows.map((r) => r.key)).toEqual([
      "ticket",
      "commission",
      "net",
      "food",
      "contribution",
    ])
    // Every row is a term that IS summed into the figure below it.
    const ticket = cash(keep.rows[0].value)
    const commission = cash(keep.rows[1].value)
    const net = cash(keep.rows[2].value)
    expect(net).toBeCloseTo(ticket + commission, 2)
  })

  it("warns that a contribution built on an uncosted line is generous", () => {
    const o = order()
    const keep = buildOrderKeep(o, costsFor(o))
    expect(keep.note).toContain("less is really left")
  })

  it("draws no food or contribution row when nothing on the order is costed", () => {
    const o = order()
    const costs = resolveLineCosts({
      lines: flattenOrderLines(o),
      recipeBySku: new Map(),
      costByRecipe: new Map(),
      commissionRate: 0.25,
      ticket: ticketOf(o),
    })
    const keep = buildOrderKeep(o, costs)
    expect(keep.rows.map((r) => r.key)).toEqual(["ticket", "commission", "net"])
  })
})

describe("buildOrderStrip", () => {
  it("draws five cells and judges none of them (ruling O-R2)", () => {
    const o = order()
    const cells = buildOrderStrip(o, costsFor(o))
    expect(cells.map((c) => c.label)).toEqual([
      "Ticket",
      "App fee",
      "After app fees",
      "Food cost",
      "Left after fees and food",
    ])
    for (const cell of cells) expect(cell.reference).toBeUndefined()
  })

  it("prints an in-house order's commission as an em dash, not $0.00", () => {
    const o = order({ platform: "css-pos", commission: 0 })
    const cells = buildOrderStrip(o, costsFor(o, { commissionRate: 0 }))
    expect(cells[1].value).toBe(DASH)
  })

  it("names how many lines are not costed", () => {
    const o = order()
    const cells = buildOrderStrip(o, costsFor(o))
    expect(cells[3].delta).toBe("1 item with no food cost")
  })
})

describe("buildOrderHead / timeline / platform", () => {
  it("heads the page with the order's own id and the channel that took it", () => {
    const head = buildOrderHead(order())
    expect(head.title).toBe("Order #4821")
    expect(head.sub).toBe("DoorDash · Aug 21, 9:32pm · 2 items")
  })

  it("prints the placed time on the store's clock and the sync time as an instant", () => {
    const rows = buildOrderTimeline(order())
    const byLabel = new Map(rows.map((r) => [r.label, r.value]))
    expect(byLabel.get("Placed")).toBe("Aug 21, 9:32pm")
    expect(String(byLabel.get("Came in here"))).toContain("UTC")
  })

  it("states the platform facts it has and em-dashes the ones it does not", () => {
    const rows = buildOrderPlatform(order({ externalDisplayId: null }))
    const byLabel = new Map(rows.map((r) => [r.label, r.value]))
    expect(byLabel.get("Channel")).toBe("DoorDash")
    expect(byLabel.get("Order number")).toBe(DASH)
    expect(byLabel.get("How it went out")).toBe("Delivery")
  })
})

describe("buildNeedsYou", () => {
  it("is empty — not a queue of length zero — when every line is costed", () => {
    const o = order()
    const lines = flattenOrderLines(o)
    const costs = resolveLineCosts({
      lines,
      recipeBySku: new Map([
        ["SKU-SLIDER", "r-slider"],
        ["SKU-ONION", "r-onion"],
        ["SKU-FRIES", "r-fries"],
      ]),
      costByRecipe: new Map([
        ["r-slider", { totalCost: 3.1, partial: false }],
        ["r-onion", { totalCost: 0.08, partial: false }],
        ["r-fries", { totalCost: 1.4, partial: false }],
      ]),
      commissionRate: 0.25,
      ticket: ticketOf(o),
    })

    const sd = buildNeedsYou(lines, costs, new Map())
    expect(sd.status).toBe("empty")
    // `all_clear`, NOT `no_match`. `no_match`'s copy reads "No rows fall
    // inside the current filters and date range. Widen either to see figures."
    // — on a page with neither a filter nor a range. An empty worklist is good
    // news and has to read as good news.
    expect(sd).toMatchObject({ status: "empty", reason: "all_clear" })
    expect(hasData(sd)).toBe(false)
  })

  it("raises one item per distinct unmapped sku, leading with how often it sells", () => {
    const o = order()
    const lines = flattenOrderLines(o)
    const costs = costsFor(o)

    const sd = buildNeedsYou(lines, costs, new Map([["SKU-ONION", 188]]))
    expect(hasData(sd)).toBe(true)
    const items = hasData(sd) ? sd.data : []
    expect(items).toHaveLength(1)
    expect(items[0].key).toBe("SKU-ONION")
    expect(items[0].lead).toBe("188")
    expect(items[0].unit).toBe("orders")
    expect(items[0].title).toContain("Add Grilled Onion")
    // A function cannot cross the RSC boundary — but a DESTINATION can, which
    // is the arm `QueueItem` grew. Without it this page had no `.do` at all:
    // a worklist item telling a reader to fix something, with no way to go and
    // fix it.
    expect(items[0].act).toBe("Link the add-on")
    expect(items[0].href).toBe("/dashboard/menu/add-ons")
    expect(items[0].onAct).toBeUndefined()
  })

  it("counts a sku once however many lines carry it", () => {
    const o = order({
      items: [
        {
          id: "i1",
          skuId: "SKU-SLIDER",
          name: "Double Slider",
          quantity: 1,
          price: 12,
          subItems: [
            { id: "s1", skuId: "SKU-ONION", name: "Add Grilled Onion", quantity: 1, price: 0.75, subHeader: null },
          ],
        },
        {
          id: "i2",
          skuId: "SKU-SLIDER",
          name: "Double Slider",
          quantity: 1,
          price: 12,
          subItems: [
            { id: "s2", skuId: "SKU-ONION", name: "Add Grilled Onion", quantity: 1, price: 0.75, subHeader: null },
          ],
        },
      ],
    })
    const lines = flattenOrderLines(o)
    const costs = resolveLineCosts({
      lines,
      recipeBySku: new Map([["SKU-SLIDER", "r-slider"]]),
      costByRecipe: new Map([["r-slider", { totalCost: 3.1, partial: false }]]),
      commissionRate: 0.25,
      ticket: ticketOf(o),
    })
    const sd = buildNeedsYou(lines, costs, new Map())
    const items = hasData(sd) ? sd.data : []
    expect(items).toHaveLength(1)
    // No count on file is an em dash, never a zero.
    expect(items[0].lead).toBe(DASH)
  })
})

/*
 * The bug this file could not see.
 *
 * Every fixture above has `subtotal − discount` COINCIDENTALLY equal to
 * `Σ line.price`, so for a long time the list computed the ticket one way and
 * the detail the other and all 32 tests passed. It took a reviewer reading both
 * call sites. A partially-drained order is where they part company, and it is
 * the ordinary case: Otter delivers the order first and its lines later.
 */
describe("one order, one ticket", () => {
  const PARTIAL = {
    subtotal: 36.65,
    discount: 0,
    commission: -9.16,
    // Only ONE of the three lines has been drained from Otter so far.
    items: [
      { id: "i1", skuId: "SKU-SLIDER", name: "Double Slider", quantity: 1, price: 12.0, subItems: [] },
    ],
  }

  /*
   * A REAL DoorDash row with a discount against it, read from the database on
   * 2026-08-26 — the same row `order-signs.ts` works through.
   *
   * Until this fixture existed, EVERY order fed to `orderMoney`,
   * `buildOrderStrip`, `buildOrderKeep` or `buildOrderItems` had `discount: 0`,
   * on which `subtotal + discount` and `subtotal − discount` agree to the cent.
   * So reverting `orderMoney` to the wrong one left all 3,043 tests green while
   * the page printed $112.41 for a $37.47 ticket. A discount is what tells the
   * two expressions apart, and this file had none on the detail path.
   */
  const DISCOUNTED = { subtotal: 74.94, discount: -37.47, commission: -9.37 }

  function ticketOnDetail(over: Partial<OrderDetail> = PARTIAL) {
    const o = order(over)
    const lines = flattenOrderLines(o)
    const costs = resolveLineCosts({
      lines,
      recipeBySku: new Map(),
      costByRecipe: new Map(),
      commissionRate: commissionRateOf(o),
      ticket: ticketOf(o),
    })
    return buildOrderStrip(o, costs).find((c) => c.label === "Ticket")?.value
  }

  function ticketOnList(over: { subtotal: number; discount: number; commission: number } = PARTIAL) {
    const res = listResponse({
      rows: [listRow({ subtotal: over.subtotal, discount: over.discount, commission: over.commission })],
    })
    return buildOrdersList(res, { channels: [], search: "", range: ONE_DAY }).rows[0].ticket
  }

  it("prints the same ticket on the list and on the order's own page", () => {
    expect(ticketOnDetail()).toBe(ticketOnList())
  })

  it("reads the ticket off the order's columns, not off the lines drained so far", () => {
    // Σ line.price is $12.00 here. The customer was charged $36.65.
    expect(ticketOnDetail()).toBe("$36.65")
  })

  it("prints the same ticket on both surfaces when the order carried a DISCOUNT", () => {
    expect(ticketOnDetail(DISCOUNTED)).toBe(ticketOnList(DISCOUNTED))
  })

  it("adds the negative discount rather than subtracting it, on the detail page too", () => {
    // `subtotal − discount` reads as the obvious formula and returns $112.41
    // on this row — three times the ticket, in the direction that flatters.
    expect(ticketOnDetail(DISCOUNTED)).toBe("$37.47")
    expect(ticketOnDetail(DISCOUNTED)).not.toBe("$112.41")
  })

  it("carries the same ticket into the money chain, not just the strip", () => {
    const o = order(DISCOUNTED)
    const chain = buildOrderKeep(o, costsFor(o))
    expect(chain.rows.find((r) => r.key === "ticket")?.value).toBe("$37.47")
  })
})

/*
 * One page, one ticket — the second half of it.
 *
 * The strip printed `ticketOf` and the Items table printed `Σ line.price`, one
 * above the other, and nothing on the page said they were different
 * quantities. On the fidelity gate's own pinned order that was $35.19 over
 * $32.19, and "After app fees" $26.39 over an after-commission total of $24.14.
 *
 * Measured over the 500 most recently drained orders on 2026-08-26:
 * 264 reconcile exactly, 176 have lines summing ABOVE the ticket (an
 * order-level discount the lines do not carry), 60 below it (lines missing or
 * partial, median $3.59, max $40.47). Two causes, two treatments — the
 * discount is distributed onto the lines, the shortfall is drawn as a term.
 */
describe("the items table and the ticket above it", () => {
  const items = (o: OrderDetail) => buildOrderItems(o, costsFor(o))
  const strip = (o: OrderDetail, label: string) =>
    buildOrderStrip(o, costsFor(o)).find((c) => c.label === label)?.value

  /*
   * The gate's own pinned order, read from the database on 2026-08-26:
   * subtotal 35.19, NO discount, $8.80 of commission (25.0%) and lines that
   * sum to 32.19. Its $3.00 gap is missing lines, not a discount — which is
   * why one message for both causes would have been wrong about this one.
   */
  const PINNED = {
    subtotal: 35.19,
    discount: 0,
    commission: -8.8,
    items: [
      { id: "i1", skuId: "SKU-SLIDER", name: "Double Slider", quantity: 1, price: 24.19, subItems: [] },
      { id: "i2", skuId: "SKU-FRIES", name: "Cheese Fries", quantity: 1, price: 8.0, subItems: [] },
    ],
  }

  /** A 50%-off order whose lines carry the FULL menu price. 176 of 500 look like this. */
  const HALF_OFF = {
    subtotal: 41.5,
    discount: -20.75,
    commission: -5.19,
    items: [
      {
        id: "i1", skuId: "SKU-SLIDER", name: "Double Slider", quantity: 1, price: 24.0,
        subItems: [
          { id: "s1", skuId: "SKU-ONION", name: "Add Grilled Onion", quantity: 1, price: 1.5, subHeader: "Extras" },
        ],
      },
      { id: "i2", skuId: "SKU-FRIES", name: "Cheese Fries", quantity: 1, price: 16.0, subItems: [] },
    ],
  }

  it("draws no chain at all when the lines already reach the ticket", () => {
    // The default fixture: Σ line.price === subtotal === ticket.
    expect(items(order()).reconcile).toEqual([])
    expect(items(order()).total.price).toBe(strip(order(), "Ticket"))
  })

  it("totals the lines to the ticket the strip prints, on a discounted order", () => {
    const o = order(HALF_OFF)
    expect(strip(o, "Ticket")).toBe("$20.75")
    expect(items(o).total.price).toBe("$20.75")
    // …and the after-commission column reaches the same net the money panel does.
    expect(items(o).total.keep).toBe(strip(o, "After app fees"))
  })

  it("says the discount was spread rather than leaving the lines unexplained", () => {
    expect(items(order(HALF_OFF)).meta).toContain("$20.75 off, spread across the items")
    // And says nothing of the sort when there was no discount.
    expect(items(order()).meta).not.toContain("spread")
  })

  it("names the shortfall as a term and closes the chain on the ticket", () => {
    const o = order(PINNED)
    const chain = items(o).reconcile
    expect(chain.map((r) => r.label)).toEqual(["Items not listed here", "Ticket"])
    expect(chain[0].price).toBe("$3.00")
    expect(chain[1].price).toBe("$35.19")
    expect(chain[1].price).toBe(strip(o, "Ticket"))
    expect(chain[1].keep).toBe(strip(o, "After app fees"))
    expect(chain[1].strong).toBe(true)
  })

  it("makes every row of that chain add up — note 39, on both money columns", () => {
    const t = items(order(PINNED))
    const [missing, ticket] = t.reconcile
    expect(cash(t.total.price) + cash(missing.price)).toBeCloseTo(cash(ticket.price), 2)
    expect(cash(t.total.keep) + cash(missing.keep)).toBeCloseTo(cash(ticket.keep), 2)
  })

  it("states the shortfall in the meta too, where a reader meets the section", () => {
    expect(items(order(PINNED)).meta).toContain("$3.00 of the ticket is for items not listed here")
  })

  it("never invents a shortfall out of a discount", () => {
    // `lineScale` scales lines DOWN to the ticket, never up, so the residual
    // cannot be negative — the discounted order has no chain at all.
    expect(items(order(HALF_OFF)).reconcile).toEqual([])
  })
})

/*
 * The margin column, under a Contribution figure that was always right.
 *
 * `keep = line.price × (1 − commissionRate)` applied a correct rate to a price
 * the customer never paid: 315 of 500 orders carry an order-level discount,
 * and on those the line total runs a median 24.95% above the ticket. So the
 * table's Margin column was inflated on the majority of orders, directly
 * beneath a Contribution computed correctly from `netOf`.
 */
describe("a margin the order actually earned", () => {
  it("prices each line at what the customer paid before taking the rate off it", () => {
    // Half off: a $20.00 line was paid $10.00, and at 12.5% commission keeps
    // $8.75. On the menu price it would have reported $17.50.
    const o = order({
      subtotal: 20,
      discount: -10,
      commission: -1.25,
      items: [{ id: "i1", skuId: "SKU-SLIDER", name: "Double Slider", quantity: 1, price: 20, subItems: [] }],
    })
    const row = buildOrderItems(o, costsFor(o)).rows[0]
    expect(row.price).toBe("$10.00")
    expect(row.keep).toBe("$8.75")
    // (8.75 − 3.10) / 8.75 = 64.6%. On the undiscounted $17.50 keep it would
    // have read 82.3% — a figure that flatters by nearly twenty points.
    expect(row.margin).toBe("64.6%")
  })

  it("agrees with the order-level contribution the strip prints above it", () => {
    const o = order({
      subtotal: 41.5,
      discount: -20.75,
      commission: -5.19,
      items: [
        { id: "i1", skuId: "SKU-SLIDER", name: "Double Slider", quantity: 1, price: 25.5, subItems: [] },
        { id: "i2", skuId: "SKU-FRIES", name: "Cheese Fries", quantity: 1, price: 16.0, subItems: [] },
      ],
    })
    const t = buildOrderItems(o, costsFor(o))
    const cells = buildOrderStrip(o, costsFor(o))
    const contribution = cash(cells.find((c) => c.label === "Left after fees and food")?.value ?? "0")
    // The table's own bottom line: after commission, less the costed food.
    expect(cash(t.total.keep) - cash(t.total.cost)).toBeCloseTo(contribution, 2)
  })
})

describe("a margin nothing can be believed about", () => {
  it("renders an em dash rather than a flattering figure when keep is negative", () => {
    // A rate above 1 is reachable on a partially-drained order whose recorded
    // commission exceeds the lines on file. `(keep − cost) / keep` then divides
    // by a negative and returns a finite 400.0% — the kind of wrong number a
    // reader acts on because nothing about it looks wrong.
    const o = order({ subtotal: 10, discount: 0, commission: -14 })
    const lines = flattenOrderLines(o)
    const costs: LineCost[] = lines.map((l, i) => ({
      key: l.key, name: l.name, modifier: l.modifier, quantity: l.quantity,
      price: l.price, charged: l.price, keep: -1, cost: i === 0 ? 3 : null,
      uncostedReason: i === 0 ? null : ("unmapped" as const),
    }))
    for (const row of buildOrderItems(o, costs).rows) {
      expect(row.margin).toBe(DASH)
    }
  })
})

/*
 * The signs, at the adapter's own level.
 *
 * `order-signs.test.ts` pins the three helpers against a real row. This pins
 * the thing a reader would actually SEE: a marketplace order must never report
 * keeping more than it sold for, and a discount must never make the ticket
 * bigger.
 */
describe("money that moves the right way", () => {
  // A real DoorDash row, read from the database on 2026-08-26.
  const REAL = { subtotal: 74.94, discount: -37.47, commission: -9.37 }

  it("nets a marketplace order DOWN, never up", () => {
    const list = buildOrdersList(
      listResponse({ rows: [listRow({ platform: "doordash", ...REAL })] }),
      { search: "", channels: [], range: ONE_DAY },
    )
    expect(list.rows[0].ticket).toBe("$37.47")
    expect(list.rows[0].fees).toBe("$9.37")
    expect(list.rows[0].net).toBe("$28.10")
  })

  it("charges the marketplace's rate on the discounted ticket", () => {
    // 9.37 / 37.47 is DoorDash's own 25%. Against the undiscounted 74.94 it
    // would read 12.5%, and against `subtotal − discount` just 8.3%.
    expect(commissionRateOf(order(REAL))! * 100).toBeCloseTo(25, 1)
  })

  it("keeps the strip's marketplace fees positive", () => {
    const cells = buildOrdersStrip(
      listResponse({
        totals: {
          orders: 187,
          netSales: 1000,
          commission: 250,
          commissionRecorded: 250,
          commissionEstimated: 0,
          thirdPartyEstimatedCount: 0,
          thirdPartyUnknownCount: 0,
          thirdPartyNetSales: 1000,
          thirdPartyCount: 40,
          thirdPartyWithFees: 40,
        },
      }),
      null,
      noComparison,
    )
    const fees = cells.find((c) => c.label === "App fees")
    expect(fees?.value).toBe("$250")
  })
})

describe("fees the marketplace did not record", () => {
  /*
   * `OtterOrder.commission` coverage is erratic (Jan 96.9%, Apr 43.7%, May 0%
   * on 2026-08-26; 50–75% on 2026-10-28). The cell used to hide the total
   * below 95% coverage. It now prints the one commission function's total —
   * recorded fees plus the store-rate estimate for the rest, the figure the
   * P&L prints — and says how much of it is estimated.
   */
  const fees = (totals: Partial<OrderListResponse["totals"]>) =>
    buildOrdersStrip(
      listResponse({
        totals: {
          orders: 187,
          netSales: 8000,
          commission: 0,
          commissionRecorded: 0,
          commissionEstimated: 0,
          thirdPartyEstimatedCount: 0,
          thirdPartyUnknownCount: 0,
          thirdPartyNetSales: 5000,
          thirdPartyCount: 100,
          thirdPartyWithFees: 100,
          ...totals,
        },
      }),
      null,
      noComparison,
    ).find((c) => c.label === "App fees")

  it("prints a fully recorded figure as it is", () => {
    const cell = fees({ commission: 1250, commissionRecorded: 1250 })
    expect(cell?.value).toBe("$1,250")
    expect(cell?.delta).toBe("25.0% of app sales")
    expect(cell?.deltaTone).toBe("is-down")
  })

  it("prints a half-recorded range WITH its estimate, and says so, instead of hiding it", () => {
    const cell = fees({
      commission: 1300,
      commissionRecorded: 600,
      commissionEstimated: 700,
      thirdPartyWithFees: 44,
      thirdPartyEstimatedCount: 56,
    })
    expect(cell?.value).toBe("$1,300")
    expect(cell?.delta).toBe("26.0% of app sales · estimated for 56% of orders")
  })

  it("says how many orders it could not price at all", () => {
    const cell = fees({ commission: 1000, thirdPartyWithFees: 90, thirdPartyUnknownCount: 10 })
    expect(cell?.delta).toBe("20.0% of app sales · 10 with no fee on file")
  })

  it("is an em-dash, never $0, when not one marketplace order could be priced", () => {
    const cell = fees({ commission: null, thirdPartyWithFees: 0, thirdPartyUnknownCount: 100 })
    expect(cell?.value).toBe(DASH)
    expect(cell?.delta).toBe("no fees in and no rate on file")
    expect(cell?.deltaTone).toBe("is-flat")
  })

  it("calls a range with no app sales at all $0, because that one is true", () => {
    const cell = fees({ commission: 0, thirdPartyNetSales: 0, thirdPartyCount: 0, thirdPartyWithFees: 0 })
    expect(cell?.value).toBe("$0")
    expect(cell?.delta).toBe("no app sales")
  })
})

/*
 * The same three states, one row at a time.
 *
 * `OrdersRow.feesRecorded` is the flag a surface reads to tell "this order
 * paid no fees" from "this order's fee never synced" — the two look identical
 * in a right-aligned money column, because both print an em dash. Nothing
 * asserted it against `buildOrdersList`'s own output until now: hardcoding
 * `feesRecorded: true` left all 3,043 tests green, which re-ships the phone
 * telling six marketplace orders they paid nothing.
 */
describe("an em dash that means two different things", () => {
  const rowFor = (over: Parameters<typeof listRow>[0]) =>
    buildOrdersList(listResponse({ rows: [listRow(over)] }), { search: "", channels: [], range: ONE_DAY }).rows[0]

  it("marks a marketplace order with no commission on file as NOT recorded", () => {
    const row = rowFor({ platform: "doordash", commission: 0 })
    // The figure and the flag disagree on purpose: the cell has nothing to
    // print, and the flag is how a surface knows the blank is an absence.
    expect(row.fees).toBe(DASH)
    expect(row.feesRecorded).toBe(false)
  })

  it("estimates a missing fee at the store's own rate, and says it is an estimate", () => {
    const feeRates = new Map([["st1", { uberCommissionRate: 0.21, doordashCommissionRate: 0.25, doordashPickupCommissionRate: 0.06 }]])
    const row = (over: Parameters<typeof listRow>[0]) =>
      buildOrdersList(listResponse({ feeRates, rows: [listRow({ subtotal: 40, discount: -10, commission: 0, ...over })] }), {
        search: "", channels: [], range: ONE_DAY,
      }).rows[0]
    expect(row({})).toMatchObject({ fees: "est. $7.50", net: "$22.50", feesRecorded: true })
    expect(row({ fulfillmentMode: "FULFILLMENT_MODE_PICKUP" })).toMatchObject({ fees: "est. $1.80", net: "$28.20" })
    // A fee the marketplace sent always wins.
    expect(row({ commission: -6 })).toMatchObject({ fees: "$6.00", net: "$24.00" })
    // A cancelled order paid no fee.
    expect(row({ orderStatus: "OFO_STATUS_CANCELED" })).toMatchObject({ fees: DASH, feesRecorded: true })
  })

  it("marks an in-house order's em dash as recorded, because zero is the truth there", () => {
    const row = rowFor({ platform: "css-pos", commission: 0 })
    expect(row.fees).toBe(DASH)
    expect(row.feesRecorded).toBe(true)
  })

  it("marks a marketplace order that DID sync its commission as recorded", () => {
    const row = rowFor({ platform: "doordash", commission: -9.16 })
    expect(row.fees).toBe("$9.16")
    expect(row.feesRecorded).toBe(true)
  })

  it("calls a platform with no rate on file not recorded, never free", () => {
    // `commission-core.ts` rule 4: ChowNow has no rate setting, so its fee is
    // unknown, and so is what the order left behind.
    const row = rowFor({ platform: "chownow", commission: 0 })
    expect(row.feesRecorded).toBe(false)
    expect(row.net).toBe(DASH)
  })
})

describe("where an unmapped line sends you", () => {
  /*
   * An unmapped ITEM is given a recipe in the catalogue; an unmapped MODIFIER
   * is mapped against an ingredient. Two different pages, so one destination
   * for both would be a button that lands the reader somewhere they cannot do
   * the thing it just named.
   */
  it("sends a modifier to the Add-ons page and an item to the catalogue", () => {
    const o = order({
      items: [
        {
          id: "i1", skuId: "SKU-UNKNOWN", name: "Mystery Plate", quantity: 1, price: 9,
          subItems: [
            { id: "s1", skuId: "SKU-ONION", name: "Add Grilled Onion", quantity: 1, price: 0.75, subHeader: null },
          ],
        },
      ],
    })
    const lines = flattenOrderLines(o)
    const costs = resolveLineCosts({
      lines, recipeBySku: new Map(), costByRecipe: new Map(), commissionRate: 0.25, ticket: ticketOf(o),
    })

    const sd = buildNeedsYou(lines, costs, new Map())
    const items = hasData(sd) ? sd.data : []
    const byKey = new Map(items.map((i) => [i.key, i]))

    expect(byKey.get("SKU-UNKNOWN")?.act).toBe("Give it a recipe")
    expect(byKey.get("SKU-UNKNOWN")?.href).toBe("/dashboard/menu/catalog")
    expect(byKey.get("SKU-ONION")?.act).toBe("Link the add-on")
    expect(byKey.get("SKU-ONION")?.href).toBe("/dashboard/menu/add-ons")
  })
})

describe("loadComparisonOrders — an unknown commission stays unknown", () => {
  it("is null when any window's commission is null, never summed as $0", async () => {
    vi.mocked(getOrdersList)
      .mockResolvedValueOnce(listResponse())
      .mockResolvedValueOnce(listResponse({ totals: { ...listResponse().totals, commission: null } }))
    const w = { start: new Date(2026, 9, 1), end: new Date(2026, 9, 7) }
    const out = await loadComparisonOrders({} as never, [w, w])
    expect(out.totals.commission).toBeNull()
    expect(out.totals.netSales).toBeCloseTo(9_625)
  })

  it("sums when every window's commission is known", async () => {
    vi.mocked(getOrdersList).mockResolvedValue(listResponse())
    const w = { start: new Date(2026, 9, 1), end: new Date(2026, 9, 7) }
    const out = await loadComparisonOrders({} as never, [w, w])
    expect(out.totals.commission).toBe(1_368)
  })
})

describe("one order whose fee has not arrived", () => {
  const RATES = { uberCommissionRate: 0.21, doordashCommissionRate: 0.25 }
  const costsOf = (o: OrderDetail, store?: typeof RATES) =>
    resolveLineCosts({
      lines: flattenOrderLines(o),
      recipeBySku: new Map(),
      costByRecipe: new Map(),
      commissionRate: commissionRateOf(o, store),
      ticket: 20.75,
    })

  it("uses the store's own rate and says so", () => {
    const o = order({ commission: 0 })
    const cells = buildOrderStrip(o, costsOf(o, RATES), RATES)
    const cell = (l: string) => cells.find((c) => c.label === l)!
    expect(cell("App fee").value).toBe("−$5.19")
    expect(cell("App fee").delta).toBe("estimated, 25.0% of ticket")
    expect(cell("After app fees").value).toBe("$15.56")
    expect(JSON.stringify(buildOrderKeep(o, costsOf(o, RATES), RATES))).toContain("worked out from the rate on the store's page")
  })

  it("claims nothing when there is no rate either", () => {
    const o = order({ commission: 0 })
    const costs = costsOf(o)
    expect(costs.every((l) => l.keep === null)).toBe(true)
    const cells = buildOrderStrip(o, costs, null)
    const cell = (l: string) => cells.find((c) => c.label === l)!
    expect(cell("After app fees").value).toBe(DASH)
    expect(cell("App fee").delta).toBe("app fee not in yet")
    expect(JSON.stringify(cells)).not.toContain("no app took a share")
  })
})

describe("a line of three", () => {
  it("is priced for all three, add-ons included", () => {
    const o = order({ subtotal: 38.25 })
    o.items = [{ ...o.items[0], quantity: 3, subItems: [{ ...o.items[0].subItems[0], quantity: 1 }] }]
    expect(flattenOrderLines(o).map((l) => l.price)).toEqual([36, 2.25])
  })
})
