import { vi } from "vitest"
import { awaitSections } from "@/lib/counter/adapters/types"
import { getUsageSectionPromises, type UsageData } from "@/lib/counter/adapters/monitoring-usage"

/**
 * The usage page's views are private to the adapter, so a test reads them the
 * way the page does: through `getUsageSectionPromises`, over mocks that answer
 * each query. These are the mocks a test file declares with `vi.hoisted`.
 */
type MockFn = ReturnType<typeof vi.fn>
export interface UsageMocks {
  db: { $queryRaw: MockFn; serviceKey: { findMany: MockFn } }
  redis: { client: null | { lrange: MockFn } }
  openTvChannels: MockFn
}

/** The page's sections, loaded at `now` over whatever the mocks answer. */
export async function loadUsageViews(now: Date) {
  vi.useFakeTimers({ now, toFake: ["Date"] })
  try {
    const s = await awaitSections(getUsageSectionPromises())
    const data = <T>(x: { status: string; data?: T; error?: string }): T => {
      if (x.status !== "ready") throw new Error(`section is ${x.status}${x.error ? `: ${x.error}` : ""}`)
      return x.data as T
    }
    return {
      head: data(s.head), summary: data(s.summary), sources: data(s.sources),
      services: data(s.services), live: data(s.live), days: data(s.days),
    }
  } finally {
    vi.useRealTimers()
  }
}

/** Sets the mocks to answer as a database, Redis and Pusher that hold exactly `d`, then loads the views. */
export async function usageViewsOf(d: UsageData, m: UsageMocks) {
  m.db.$queryRaw
    .mockReset()
    .mockResolvedValueOnce(d.days)
    .mockResolvedValueOnce(d.hours)
    .mockResolvedValueOnce(d.readings)
    .mockResolvedValueOnce([{ today: d.aiToday, month: d.aiMonth }])
    .mockResolvedValueOnce(d.connections === null ? [] : [{ n: d.connections }])
  m.db.serviceKey.findMany.mockReset().mockResolvedValue(d.keys)
  m.openTvChannels.mockReset().mockResolvedValue(d.tvSockets)
  m.redis.client = d.pendingSeen
    ? { lrange: vi.fn().mockResolvedValue(d.pendingCapped ? Array(1000).fill("garbage") : []) }
    : null
  return loadUsageViews(d.now)
}
