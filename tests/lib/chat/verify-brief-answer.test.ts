/*
 * The fast lane's answer check, against a realistic two-store brief.
 *
 * Review of 2026-12-20: checked against every number in `facts`, paired by
 * key across windows, weeks and stores, 590 of 600 made-up percents between
 * 0.1% and 60.0% passed ("Labor was 31.7% last week" was not flagged), and a
 * bare count ("17 items to reorder") was never read at all. These pin both
 * halves: made-up figures are flagged, and every figure the brief really
 * holds — printed, or one of the few working-outs it invites — passes.
 */
import { describe, it, expect, vi } from "vitest"

vi.mock("@/lib/prisma", () => ({ prisma: {} }))

import { briefCalendar, buildPictures, renderBriefText } from "@/lib/chat/brief/build"
import { briefCheckList, checkAnswerNumbers, checkBriefAnswer, BRIEF_TOOL } from "@/lib/chat/verify-numbers"
import { money, pct } from "@/lib/counter/format"
import type { BriefFacts, BriefPictureId, BriefWindow } from "@/lib/chat/brief/types"
import type { FiledReturn, ReturnPart } from "@/lib/chat/return"

/** Deterministic noise, so the brief looks like a real one and the test is stable. */
function rng(seed: number) {
  let s = seed
  return () => {
    s = (s * 1_103_515_245 + 12_345) % 2_147_483_648
    return s / 2_147_483_648
  }
}

const TODAY = "2026-12-17" // a Thursday
const cal = briefCalendar(TODAY)
const NOW = new Date("2026-12-17T20:00:00.000Z")

function windowFor(label: string, from: string, to: string, days: number, r: () => number, scale: number): BriefWindow {
  const netSales = Math.round(days * scale * (3_600 + 900 * r()) * 100) / 100
  const laborPct = 0.22 + 0.12 * r()
  const foodCostPct = 0.27 + 0.06 * r()
  const laborDollars = netSales * laborPct
  const foodCostDollars = netSales * foodCostPct
  const kept = netSales * (0.04 + 0.12 * r())
  return { label, from, to, netSales, kept, laborDollars, laborPct, foodCostDollars, foodCostPct }
}

function windowsFor(r: () => number, scale: number): Record<string, BriefWindow> {
  return {
    yesterday: windowFor("Yesterday (Wed Dec 16)", cal.yesterday, cal.yesterday, 1, r, scale),
    sameDayLastWeek: windowFor("Same day last week (Wed Dec 9)", cal.sameDayLastWeek, cal.sameDayLastWeek, 1, r, scale),
    weekToDate: windowFor("This week so far, Mon to yesterday (Mon Dec 14 – Wed Dec 16)", cal.weekToDate!.start, cal.weekToDate!.end, 3, r, scale),
    sameDaysLastWeek: windowFor("Same days last week (Mon Dec 7 – Wed Dec 9)", cal.sameDaysLastWeek!.start, cal.sameDaysLastWeek!.end, 3, r, scale),
    lastWeek: windowFor("Last week (Mon Dec 7 – Sun Dec 13)", cal.lastWeek.start, cal.lastWeek.end, 7, r, scale),
    weekBefore: windowFor("Week before (Mon Nov 30 – Sun Dec 6)", cal.weekBefore.start, cal.weekBefore.end, 7, r, scale),
  }
}

function realisticFacts(): BriefFacts {
  const r = rng(20261217)
  const hollywood = windowsFor(r, 0.55)
  const glendale = windowsFor(r, 0.45)
  const combine = (a: BriefWindow, b: BriefWindow): BriefWindow => {
    const netSales = a.netSales + b.netSales
    const laborDollars = a.laborDollars + b.laborDollars
    const foodCostDollars = a.foodCostDollars + b.foodCostDollars
    return {
      ...a,
      netSales,
      kept: a.kept + b.kept,
      laborDollars,
      laborPct: laborDollars / netSales,
      foodCostDollars,
      foodCostPct: foodCostDollars / netSales,
    }
  }
  const windows = Object.fromEntries(Object.keys(hollywood).map((k) => [k, combine(hollywood[k], glendale[k])]))
  const weeks = cal.weeks.map((w, i) =>
    i === cal.weeks.length - 1 ? { ...windows.lastWeek, label: "Week of Dec 7" } : i === cal.weeks.length - 2 ? { ...windows.weekBefore, label: "Week of Nov 30" } : windowFor(`Week of ${w.start}`, w.start, w.end, 7, r, 1),
  )
  const days = Array.from({ length: 14 }, (_, i) => ({
    date: new Date(Date.parse(`${cal.yesterday}T00:00:00Z`) - (13 - i) * 86_400_000).toISOString().slice(0, 10),
    netSales: Math.round((3_400 + 1_200 * r()) * 100) / 100,
  }))
  return {
    businessDay: TODAY,
    stores: [
      { id: "s1", name: "Hollywood" },
      { id: "s2", name: "Glendale" },
    ],
    today: { netSalesSoFar: 2_310.4, priorSameTime: 2_188.15, against: "so far today (through noon), vs the same time last Thursday", throughHour: 12, perStore: [] },
    windows,
    weeks,
    days,
    perStore: [
      { storeId: "s1", storeName: "Hollywood", windows: hollywood },
      { storeId: "s2", storeName: "Glendale", windows: glendale },
    ],
    topSellers: [
      { itemName: "Double Slider", qty: 412, revenue: 4_120 },
      { itemName: "Fries", qty: 388, revenue: 1_552 },
      { itemName: "Carne Asada Burrito", qty: 201, revenue: 2_613 },
    ],
    priceMovers: [
      { itemId: "ground beef", name: "ground beef", unit: "lb", latest: 4.62, median: 4.2, change: 0.42, movePct: 0.1, at: "2026-12-12" },
      { itemId: "avocado", name: "avocado", unit: "case", latest: 61.5, median: 54, change: 7.5, movePct: 0.1389, at: "2026-12-10" },
    ],
    invoices: { inReview: 9, sample: [{ id: "inv1", vendor: "Sysco", number: "N1", total: 812.5 }] },
    inventory: [
      { storeId: "hollywood", storeName: "Hollywood", countedOn: "Sun, Dec 13", reorderNow: 3, reorderSoon: 6, urgent: [{ itemId: "buns", name: "buns", state: "Order today", order: "2 cases", vendor: "Sysco" }, { itemId: "ground beef", name: "ground beef", state: "Order today", order: "2 cases", vendor: "Sysco" }] },
      { storeId: "glendale", storeName: "Glendale", countedOn: "Sun, Dec 13", reorderNow: 2, reorderSoon: 4, urgent: [{ itemId: "avocado", name: "avocado", state: "Order today", order: "2 cases", vendor: "Sysco" }] },
    ],
    checks: [
      { storeName: "Hollywood", onTimePct: 92, missed: 1, late: 2, open: 3 },
      { storeName: "Glendale", onTimePct: 88, missed: 2, late: 1, open: 1 },
    ],
    crew: [
      { storeName: "Hollywood", date: TODAY, scheduledHours: 46, shifts: 7, openSlots: 1 },
      { storeName: "Glendale", date: TODAY, scheduledHours: 38, shifts: 6, openSlots: 0 },
    ],
    weather: [
      { storeName: "Hollywood", date: TODAY, label: "Sunny", highF: 68, lowF: 50, rainChancePct: 10 },
      { storeName: "Glendale", date: TODAY, label: "Cloudy", highF: 66, lowF: 49, rainChancePct: 20 },
    ],
    caveats: [],
  }
}

const facts = realisticFacts()
const pictures = buildPictures(facts)
const brief = { text: renderBriefText(facts, cal, NOW, [], Object.keys(pictures) as BriefPictureId[]), facts }

const filedOf = (figures: Array<{ value: string; label: string }> = [], verdict = ""): FiledReturn => ({
  verdict,
  department: "Sales",
  scope: "",
  figures,
  followUps: [],
  show: [],
})
const prose = (text: string) => checkBriefAnswer(brief, filedOf(), text).unchecked

const PHRASE: Record<string, string> = {
  yesterday: "yesterday",
  sameDayLastWeek: "the same day last week",
  weekToDate: "this week so far",
  sameDaysLastWeek: "the same days last week",
  lastWeek: "last week",
  weekBefore: "the week before",
}

describe("checkBriefAnswer — made-up figures are flagged", () => {
  it("flags at least 95% of made-up percents between 0.1% and 60.0%", () => {
    const templates = [
      (x: string) => `Labor was ${x}% last week.`,
      (x: string) => `Food cost ran ${x}% yesterday.`,
      (x: string) => `Net sales are up ${x}% this week so far.`,
      (x: string) => `We kept ${x}% of sales last week.`,
      (x: string) => `Hollywood's labor was ${x}% the week before.`,
    ]
    let total = 0
    let flagged = 0
    for (const t of templates) {
      let mine = 0
      for (let i = 1; i <= 600; i++) {
        const x = (i / 10).toFixed(1)
        total++
        if (prose(t(x)).length > 0) {
          flagged++
          mine++
        }
      }
      // Every measure on its own, not just on average.
      expect(mine / 600).toBeGreaterThanOrEqual(0.95)
    }
    expect(flagged / total).toBeGreaterThanOrEqual(0.95)
    // The review's own example.
    expect(prose("Labor was 31.7% last week.")).toEqual(
      Math.abs(facts.windows.lastWeek.laborPct * 100 - 31.7) < 0.05 ? [] : ["31.7%"],
    )
    // A 3,000-answer sweep (about 1 ms each): over the 5 s default on a slow CI runner.
  }, 30_000)

  it("flags a made-up percent in a figure, read with its label", () => {
    const bad = checkBriefAnswer(brief, filedOf([{ value: "41.3%", label: "Labor last week" }]), "")
    expect(bad.figures).toEqual([true])
    expect(bad.unchecked).toEqual(["41.3%"])
  })

  it("reads bare counts with a unit word and flags the ones the brief does not hold", () => {
    expect(prose("You have 17 items to reorder now.")).toEqual(["17 items"])
    expect(prose("There are 12 invoices in review.")).toEqual(["12 invoices"])
    expect(prose("Hollywood has 51 hours scheduled today.")).toEqual(["51 hours"])
    // Counts the brief holds, including the all-store sum the start card shows.
    expect(prose("You have 5 items to reorder now and 9 invoices in review.")).toEqual([])
    expect(prose("Hollywood has 46 hours scheduled today across 7 shifts; 84 hours across both stores.")).toEqual([])
  })

  it("does not accept a percent just because two unrelated numbers divide to it", () => {
    // Glendale's food cost over Hollywood's sales, or one week's kept over another's sales.
    const odd = (facts.perStore[1].windows.lastWeek.foodCostDollars / facts.perStore[0].windows.lastWeek.netSales) * 100
    expect(prose(`Food cost was ${odd.toFixed(1)}% last week.`)).not.toEqual([])
  })
})

describe("checkBriefAnswer — every figure really in the brief passes", () => {
  it("passes the brief's own text", () => {
    expect(checkBriefAnswer(brief, filedOf([], "x"), brief.text).unchecked).toEqual([])
  })

  it("passes every window's figures, all stores and each store, as an answer would word them", () => {
    const lines: string[] = []
    const scopes = [
      { name: "All stores", windows: facts.windows },
      ...facts.perStore.map((s) => ({ name: s.storeName, windows: s.windows })),
    ]
    for (const s of scopes) {
      for (const [key, w] of Object.entries(s.windows)) {
        const when = PHRASE[key]
        lines.push(
          `${s.name} net sales were ${money(w.netSales)} ${when}.`,
          `${s.name} kept ${money(w.kept)} ${when}, ${pct(w.kept / w.netSales)} of sales.`,
          `${s.name} labor was ${money(w.laborDollars)} ${when}, ${pct(w.laborPct)} of sales.`,
          `${s.name} food cost was ${pct(w.foodCostPct)} ${when}.`,
        )
        if (s.name !== "All stores") lines.push(`${s.name} brought in ${pct(w.netSales / facts.windows[key].netSales)} of sales ${when}.`)
      }
      for (const [now, then] of [
        ["yesterday", "sameDayLastWeek"],
        ["weekToDate", "sameDaysLastWeek"],
        ["lastWeek", "weekBefore"],
      ]) {
        const a = s.windows[now]
        const b = s.windows[then]
        lines.push(
          `${s.name} net sales ${PHRASE[now]} were up ${pct(Math.abs(a.netSales / b.netSales - 1))} on ${PHRASE[then]}, a change of ${money(Math.abs(a.netSales - b.netSales))}.`,
          `${s.name} labor ${PHRASE[now]} moved ${pct(Math.abs(a.laborPct - b.laborPct))} against ${PHRASE[then]}.`,
          `${s.name} kept ${money(Math.abs(a.kept - b.kept))} ${a.kept >= b.kept ? "more" : "less"} ${PHRASE[now]} than ${PHRASE[then]}.`,
        )
      }
    }
    const [h, g] = facts.perStore
    lines.push(`Hollywood out-sold Glendale by ${money(Math.abs(h.windows.lastWeek.netSales - g.windows.lastWeek.netSales))} last week.`)
    lines.push(`Sales today are ${money(facts.today!.netSalesSoFar)}, up 5.6% on the same time last Thursday.`)
    lines.push("Ground beef is at $4.62 a pound against a median of $4.20, up 10.0% on its usual price.")
    lines.push("Rain chance is 20% at Glendale; Hollywood's store checks were 92% on time.")
    const text = lines.join("\n")
    expect(lines.filter((l) => prose(l).length > 0).map((l) => `${l} -> ${prose(l)}`)).toEqual([])
    expect(prose(text)).toEqual([])
  })

  it("checks figures the same way on the client, off the part the lane writes", () => {
    const part: ReturnPart = {
      type: `tool-${BRIEF_TOOL}`,
      state: "output-available",
      output: { asOf: "x", facts, check: briefCheckList(brief) },
    }
    const good = pct(facts.windows.lastWeek.laborPct)
    const ok = checkAnswerNumbers([part], filedOf([{ value: good, label: "Labor last week" }]), `Labor was ${good} last week.`)
    expect(ok.unchecked).toEqual([])
    const bad = checkAnswerNumbers([part], filedOf(), "Labor was 41.3% last week, and 17 items need reordering.")
    expect(bad.unchecked).toEqual(["41.3%", "17 items"])
  })
})
