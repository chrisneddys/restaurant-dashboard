import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { prisma, facts } = vi.hoisted(() => ({
  facts: vi.fn(),
  prisma: {
    screen: { findMany: vi.fn() },
    screenMedia: { findMany: vi.fn() },
    screenSlide: { findMany: vi.fn() },
    screenEvent: { findMany: vi.fn(async () => []) },
  },
}))
vi.mock("@/lib/prisma", () => ({ prisma }))
vi.mock("@/lib/account-stores", () => ({ getAccountStores: async () => [{ id: "gl", name: "Chris N Eddys - Glendale" }] }))
vi.mock("@/lib/screens/tv-cache", () => ({ seenAt: async () => new Map() }))
const push = vi.hoisted(() => ({ on: false }))
vi.mock("@/lib/screens/push", () => ({ liveTvs: async () => null, pushConfig: () => (push.on ? {} : null) }))
vi.mock("@/lib/counter/adapters/screen-register", () => ({ loadRegisterFacts: facts }))

import { loadScreens } from "@/lib/counter/adapters/screens"

// 2:00 pm in Los Angeles.
const NOW = new Date("2026-12-24T22:00:00Z")
const tv = (id: string, name: string, minutesAgo: number) => ({
  id, name, storeId: "gl", device: null, lastSeenAt: new Date(NOW.getTime() - minutesAgo * 60_000), tokenHash: id.repeat(12), playlistId: "p1", times: [],
})
const hours = ["2026-12-22", "2026-12-23", "2026-12-24"].flatMap((day) => [13, 14].map((hour) => ({ storeId: "gl", day, hour })))
const coke = (day: string, price: number) => ({ storeId: "gl", name: "Mexican Coke", price, day, n: 9 })

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  prisma.screen.findMany.mockResolvedValue([tv("a", "Left", 1), tv("b", "Right", 90)])
  // 5:30 am UTC on the 23rd is still the evening of the 22nd at the store.
  prisma.screenMedia.findMany.mockResolvedValue([{ id: "m1", name: "Menu", storeId: null, blobKey: "k", width: 1, height: 1, createdAt: new Date("2026-11-23T05:30:00Z") }])
  prisma.screenSlide.findMany.mockResolvedValue([{ playlistId: "p1", mediaId: "m1", seconds: 10 }])
  facts.mockResolvedValue({ prices: [coke("2026-11-22", 4.2), coke("2026-12-20", 4.5), coke("2026-12-21", 4.5)], pricesFrom: "2026-11-08", hours })
  push.on = false
})
afterEach(() => vi.useRealTimers())

describe("what a menu board warns about", () => {
  it("names the dark TV, and says a shared picture once for both TVs", async () => {
    const { warnings } = await loadScreens("acc1")
    expect(warnings.map((w) => [w.what, w.why])).toEqual([
      ["Glendale, Right TV is off while the store is open", "Check power, then Wi-Fi."],
      [
        "Glendale, Left and Right: 1 menu price changed since the picture went up",
        "Mexican Coke was $4.20, now $4.50. The picture is from Nov 22. If it shows an old price, put up a new one.",
      ],
    ])
    expect(facts.mock.calls[0][0]).toMatchObject({ accountId: "acc1", storeIds: ["gl"], oldestUpload: new Date("2026-11-22T21:30:00Z") })
  })

  it("leaves a dark TV alone on a day the store sells nothing", async () => {
    facts.mockResolvedValue({ prices: [], pricesFrom: null, hours: hours.filter((h) => h.day !== "2026-12-24") })
    expect((await loadScreens("acc1")).warnings).toEqual([])
  })

  it("calls no TV dark when Pusher did not answer", async () => {
    push.on = true
    expect((await loadScreens("acc1")).warnings.map((w) => w.kind)).toEqual(["prices"])
  })

  it("compares a picture older than the prices on file from the first of them", async () => {
    facts.mockResolvedValue({ prices: [coke("2026-12-01", 4.2), coke("2026-12-20", 4.5), coke("2026-12-21", 4.5)], pricesFrom: "2026-12-01", hours: [] })
    expect((await loadScreens("acc1")).warnings).toHaveLength(1)
  })

  it("still loads the page when the register read fails", async () => {
    facts.mockRejectedValue(new Error("db down"))
    const d = await loadScreens("acc1")
    expect(d.screens).toHaveLength(2)
    expect(d.warnings).toEqual([])
  })
})
