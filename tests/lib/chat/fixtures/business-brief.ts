import { barsOf } from "@/lib/chat/present"
import type { BriefFacts, BriefWindow, BusinessBrief } from "@/lib/chat/brief/types"

const w = (label: string, from: string, to: string, netSales: number, kept: number, labor: number, food: number): BriefWindow => ({
  label,
  from,
  to,
  netSales,
  kept,
  laborDollars: labor,
  laborPct: labor / netSales,
  foodCostDollars: food,
  foodCostPct: food / netSales,
})

/** A small, hand-made brief: two stores, yesterday 2026-12-16 (Tue). */
export function briefFixture(over: Partial<BusinessBrief> = {}): BusinessBrief {
  const weeks = [
    w("Week of Oct 20", "2026-10-20", "2026-10-26", 51000, 5200, 12000, 15300),
    w("Week of Oct 27", "2026-10-27", "2026-11-02", 52000, 5400, 12100, 15500),
    w("Week of Dec 8", "2026-12-08", "2026-12-14", 55200, 6100, 12700, 16600),
  ]
  const facts: BriefFacts = {
    businessDay: "2026-12-17",
    stores: [
      { id: "s1", name: "Hollywood" },
      { id: "s2", name: "Glendale" },
    ],
    today: { netSalesSoFar: 3120, priorSameTime: 2980, against: "so far today (through 2 pm), vs the same time last Wednesday", throughHour: 14, perStore: [] },
    windows: {
      yesterday: w("Yesterday (Tue Dec 16)", "2026-12-16", "2026-12-16", 8210, 1020, 1979, 2447),
      sameDayLastWeek: w("Same day last week (Tue Dec 9)", "2026-12-09", "2026-12-09", 7900, 950, 1950, 2400),
      weekToDate: w("This week so far (Mon Dec 15 – Tue Dec 16)", "2026-12-15", "2026-12-16", 15800, 1800, 3900, 4700),
      sameDaysLastWeek: w("Same days last week (Mon Dec 8 – Tue Dec 9)", "2026-12-08", "2026-12-09", 15100, 1750, 3800, 4600),
      lastWeek: weeks[2],
    },
    weeks,
    days: [
      { date: "2026-12-15", netSales: 7590 },
      { date: "2026-12-16", netSales: 8210 },
    ],
    perStore: [],
    topSellers: [{ itemName: "Double Slider", qty: 412, revenue: 4120 }],
    priceMovers: [],
    invoices: { inReview: 3, sample: [{ id: "inv1", vendor: "Sysco", number: "N1", total: 812.5 }] },
    inventory: [{ storeId: "hollywood", storeName: "Hollywood", countedOn: "Sun, Dec 13", reorderNow: 2, reorderSoon: 4, urgent: [{ itemId: "ground beef", name: "ground beef", state: "Order today", order: "2 cases", vendor: "Sysco" }, { itemId: "buns", name: "buns", state: "Order today", order: "2 cases", vendor: "Sysco" }] }],
    checks: null,
    crew: null,
    weather: null,
    caveats: [],
  }
  const weeksSales = barsOf("Net sales by week", weeks.map((x) => x.label), weeks.map((x) => x.netSales), "money")!
  return {
    version: 1,
    accountId: "acct-A",
    businessDay: "2026-12-17",
    asOf: "2026-12-17T21:00:00.000Z",
    builtAt: "2026-12-17T21:01:00.000Z",
    stamp: "2026-12-17T21:00:00.000Z",
    text: "# BUSINESS BRIEF\nYesterday (Tue Dec 16): net sales $8,210; kept $1,020; labor $1,979 (24.1%); food cost $2,447 (29.8%)\n## PICTURES you may show\nweeksSales: bars",
    facts,
    pictures: { weeksSales },
    cards: [],
    unavailable: [],
    buildMs: 5,
    ...over,
  }
}
