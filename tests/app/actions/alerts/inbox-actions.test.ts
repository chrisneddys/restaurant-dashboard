// getAlertInbox / acknowledgeAlert / dismissAlert — the read+act layer for the
// alert inbox. The Alert table had been ingested on a schedule with no UI at
// all; these pin the scoping rules that keep the inbox trustworthy: owner-only,
// account-scoped, bounded to the relevance horizon, open-by-default.

import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("next-auth", () => ({ getServerSession: vi.fn() }))
vi.mock("@/lib/auth", () => ({
  authOptions: {},
  hasOwnerAccess: (role: string) => role === "OWNER" || role === "DEVELOPER",
}))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("@/lib/cache/cached", () => ({ bustTags: vi.fn() }))

vi.mock("@/lib/prisma", () => ({
  prisma: {
    store: { findMany: vi.fn() },
    alert: {
      findMany: vi.fn(),
      groupBy: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      updateManyAndReturn: vi.fn(),
      count: vi.fn(),
    },
    $transaction: vi.fn(),
    // The account's hard mutes. Zero rows on the live database; the inbox asks
    // for the RULES rather than a count so the "Muted" segment can report a
    // measurement instead of a hard-coded empty list.
    alertPreference: { findMany: vi.fn() },
  },
}))

import { getServerSession } from "next-auth"
import { prisma } from "@/lib/prisma"
import {
  getAlertInbox,
  acknowledgeAlert,
  dismissAlert,
  clearOpenAlerts,
  reopenAlerts,
  closeAlerts,
} from "@/app/actions/alerts/inbox-actions"
import { ANOMALY_RELEVANCE_DAYS } from "@/lib/anomaly-window"
import { revalidatePath } from "next/cache"
import { bustTags } from "@/lib/cache/cached"
import { alertsCacheTag } from "@/lib/alerts/cache-tag"

const owner = { user: { id: "u1", accountId: "acct-A", role: "OWNER" } }

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(prisma.alert.groupBy).mockResolvedValue([] as never)
  vi.mocked(prisma.alert.findMany).mockResolvedValue([] as never)
  vi.mocked(prisma.store.findMany).mockResolvedValue([
    { id: "s1", name: "Hollywood", isActive: true },
  ] as never)
  vi.mocked(prisma.alertPreference.findMany).mockResolvedValue([] as never)
})

describe("getAlertInbox", () => {
  it("refuses a non-owner", async () => {
    vi.mocked(getServerSession).mockResolvedValue({
      user: { id: "u2", accountId: "acct-A", role: "VIEWER" },
    } as never)
    expect(await getAlertInbox()).toEqual({ ok: false, error: "unauthorized" })
  })

  it("returns an empty inbox when the account has no stores", async () => {
    vi.mocked(getServerSession).mockResolvedValue(owner as never)
    vi.mocked(prisma.store.findMany).mockResolvedValue([] as never)

    const res = await getAlertInbox()
    if (!res.ok) throw new Error("expected ok")
    expect(res.data.alerts).toEqual([])
    expect(res.data.counts.open).toBe(0)
    // The reads start alongside the store list now; with no active store their
    // answer is discarded and the old empty inbox comes back, mutes included.
    expect(res.data.muteRules).toEqual([])
    expect(res.data.bySource.ANOMALY_EVENT).toBe(0)
    expect(res.data.stores).toEqual([])
  })

  it("starts its three reads before the store list has come back", async () => {
    vi.mocked(getServerSession).mockResolvedValue(owner as never)
    let release!: (v: unknown) => void
    vi.mocked(prisma.store.findMany).mockReturnValue(
      new Promise((r) => (release = r)) as never,
    )
    const pending = getAlertInbox()
    await new Promise((r) => setTimeout(r, 0))
    expect(prisma.alert.findMany).toHaveBeenCalledTimes(1)
    expect(prisma.alert.groupBy).toHaveBeenCalledTimes(1)
    expect(prisma.alertPreference.findMany).toHaveBeenCalledTimes(1)
    release([{ id: "s1", name: "Hollywood", isActive: true }])
    const res = await pending
    expect(res.ok).toBe(true)
    expect(prisma.alert.findMany).toHaveBeenCalledTimes(1)
  })

  it("scopes through the account's ACTIVE stores, and to the asked store when it is one", async () => {
    vi.mocked(getServerSession).mockResolvedValue(owner as never)
    await getAlertInbox()
    const all = vi.mocked(prisma.alert.findMany).mock.calls[0]![0]!.where!
    expect(all).toMatchObject({ store: { accountId: "acct-A", isActive: true } })
    expect(all.storeId).toBeUndefined()
    const tallyWhere = vi.mocked(prisma.alert.groupBy).mock.calls[0]![0]!.where as Record<string, unknown>
    expect(tallyWhere).toMatchObject({ store: { accountId: "acct-A", isActive: true } })
    expect(tallyWhere.status).toBeUndefined()

    vi.clearAllMocks()
    vi.mocked(prisma.alert.findMany).mockResolvedValue([] as never)
    vi.mocked(prisma.alert.groupBy).mockResolvedValue([] as never)
    vi.mocked(prisma.alertPreference.findMany).mockResolvedValue([] as never)
    vi.mocked(prisma.store.findMany).mockResolvedValue([
      { id: "s1", name: "Hollywood", isActive: true },
    ] as never)
    await getAlertInbox({ storeId: "s1" })
    expect(prisma.alert.findMany).toHaveBeenCalledTimes(1)
    expect(vi.mocked(prisma.alert.findMany).mock.calls[0]![0]!.where).toMatchObject({
      storeId: "s1",
      store: { accountId: "acct-A", isActive: true },
    })
  })

  it("shows only open alerts inside the relevance horizon by default", async () => {
    vi.mocked(getServerSession).mockResolvedValue(owner as never)
    await getAlertInbox()

    const where = vi.mocked(prisma.alert.findMany).mock.calls[0]![0]!.where!
    expect(where.status).toBe("OPEN")
    const gte = (where.occurredOn as { gte: Date }).gte
    const ageDays = (Date.now() - gte.getTime()) / (24 * 60 * 60 * 1000)
    expect(ageDays).toBeGreaterThan(ANOMALY_RELEVANCE_DAYS - 1)
    expect(ageDays).toBeLessThan(ANOMALY_RELEVANCE_DAYS + 2)
  })

  it("drops the status filter when resolved history is requested", async () => {
    vi.mocked(getServerSession).mockResolvedValue(owner as never)
    await getAlertInbox({ includeResolved: true })

    const where = vi.mocked(prisma.alert.findMany).mock.calls[0]![0]!.where!
    expect(where.status).toBeUndefined()
  })

  it("ignores a storeId that isn't in the account: falls back to every active store", async () => {
    vi.mocked(getServerSession).mockResolvedValue(owner as never)
    const row = { id: "a1", storeId: "s1", status: "OPEN", acknowledgedAt: null }
    // The relation-scoped read finds nothing for a foreign store; the re-read
    // over the account's active stores is what is returned.
    vi.mocked(prisma.alert.findMany)
      .mockResolvedValueOnce([] as never)
      .mockResolvedValueOnce([row] as never)
    vi.mocked(prisma.alert.groupBy)
      .mockResolvedValueOnce([] as never)
      .mockResolvedValueOnce([
        { severity: "WATCH", status: "OPEN", source: "ANOMALY_EVENT", _count: { _all: 1 } },
      ] as never)
    const res = await getAlertInbox({ storeId: "someone-elses-store" })

    expect(prisma.alert.findMany).toHaveBeenCalledTimes(2)
    const where = vi.mocked(prisma.alert.findMany).mock.calls[1]![0]!.where!
    expect(where.storeId).toEqual({ in: ["s1"] })
    const tallyWhere = vi.mocked(prisma.alert.groupBy).mock.calls[1]![0]!.where as Record<string, unknown>
    expect(tallyWhere.storeId).toEqual({ in: ["s1"] })
    if (!res.ok) throw new Error("expected ok")
    expect(res.data.alerts).toEqual([{ ...row, storeName: "Hollywood" }])
    expect(res.data.counts.watch).toBe(1)
  })

  it("an inactive store of the account is not 'asked' either: same fallback", async () => {
    vi.mocked(getServerSession).mockResolvedValue(owner as never)
    vi.mocked(prisma.store.findMany).mockResolvedValue([
      { id: "s1", name: "Hollywood", isActive: true },
      { id: "s2", name: "Closed", isActive: false },
    ] as never)
    const res = await getAlertInbox({ storeId: "s2" })
    expect(prisma.alert.findMany).toHaveBeenCalledTimes(2)
    expect(vi.mocked(prisma.alert.findMany).mock.calls[1]![0]!.where!.storeId).toEqual({ in: ["s1"] })
    if (!res.ok) throw new Error("expected ok")
    expect(res.data.stores.map((s) => s.id)).toEqual(["s1"])
  })

  it("counts open alerts by severity", async () => {
    vi.mocked(getServerSession).mockResolvedValue(owner as never)
    // The tally is now a severity x status x source cross-tab rather than a
    // severity-only groupBy over OPEN rows, so that one result can answer the
    // three severities, the two closed statuses and the five source tallies.
    // The OPEN scope moved out of the `where` and into this projection.
    vi.mocked(prisma.alert.groupBy).mockResolvedValue([
      { severity: "CRITICAL", status: "OPEN", source: "ANOMALY_EVENT", _count: { _all: 2 } },
      { severity: "WATCH", status: "OPEN", source: "ANOMALY_EVENT", _count: { _all: 5 } },
      { severity: "WATCH", status: "DISMISSED", source: "ANOMALY_EVENT", _count: { _all: 3 } },
    ] as never)

    const res = await getAlertInbox()
    if (!res.ok) throw new Error("expected ok")
    expect(res.data.counts).toEqual({
      critical: 2,
      watch: 5,
      info: 0,
      open: 7,
      acknowledged: 0,
      // A dismissal is NOT an acknowledgement, and this is the query-level
      // half of that ruling: the two statuses are counted separately and
      // neither is read off `acknowledgedAt`, which both of them set.
      dismissed: 3,
    })
  })

  it("tallies every source, including the five that have never fired", async () => {
    vi.mocked(getServerSession).mockResolvedValue(owner as never)
    vi.mocked(prisma.alert.groupBy).mockResolvedValue([
      { severity: "CRITICAL", status: "OPEN", source: "ANOMALY_EVENT", _count: { _all: 40 } },
      { severity: "WATCH", status: "DISMISSED", source: "ANOMALY_EVENT", _count: { _all: 10 } },
    ] as never)

    const res = await getAlertInbox()
    if (!res.ok) throw new Error("expected ok")
    // All six keys present, all statuses summed — this is what the six
    // source toggles read, and a missing key would render as a missing toggle.
    expect(res.data.bySource).toEqual({
      ANOMALY_EVENT: 50,
      PRICE_DELTA: 0,
      HARRI_VARIANCE: 0,
      QUANTITY_SPIKE: 0,
      NEW_PRODUCT: 0,
      STORE_CHECK: 0,
    })
  })

  it("carries acknowledgedAt onto the row", async () => {
    vi.mocked(getServerSession).mockResolvedValue(owner as never)
    const closedAt = new Date("2026-08-26T05:48:00Z")
    vi.mocked(prisma.alert.findMany).mockResolvedValue([
      { id: "a1", storeId: "s1", status: "DISMISSED", acknowledgedAt: closedAt },
    ] as never)

    const res = await getAlertInbox({ includeResolved: true })
    if (!res.ok) throw new Error("expected ok")
    // Without it there is no time-to-close median to compute at all.
    expect(res.data.alerts[0].acknowledgedAt).toBe(closedAt)
  })
})

describe("acknowledgeAlert / dismissAlert", () => {
  it("rejects an alert belonging to another account", async () => {
    vi.mocked(getServerSession).mockResolvedValue(owner as never)
    vi.mocked(prisma.alert.findUnique).mockResolvedValue({
      id: "a1",
      store: { accountId: "acct-OTHER" },
    } as never)

    expect(await acknowledgeAlert({ alertId: "a1" })).toEqual({
      ok: false,
      error: "not_in_account",
    })
    expect(prisma.alert.update).not.toHaveBeenCalled()
  })

  it("records ACKNOWLEDGED without an explanation, EXPLAINED with one", async () => {
    vi.mocked(getServerSession).mockResolvedValue(owner as never)
    vi.mocked(prisma.alert.findUnique).mockResolvedValue({
      id: "a1",
      store: { accountId: "acct-A" },
    } as never)
    vi.mocked(prisma.alert.update).mockResolvedValue({} as never)

    await acknowledgeAlert({ alertId: "a1" })
    expect(prisma.alert.update).toHaveBeenLastCalledWith({
      where: { id: "a1" },
      data: {
        status: "ACKNOWLEDGED",
        explanation: null,
        acknowledgedAt: expect.any(Date),
      },
    })

    await acknowledgeAlert({ alertId: "a1", explanation: "  supplier return  " })
    expect(prisma.alert.update).toHaveBeenLastCalledWith({
      where: { id: "a1" },
      data: {
        status: "EXPLAINED",
        explanation: "supplier return",
        acknowledgedAt: expect.any(Date),
      },
    })
  })

  it("treats a whitespace-only explanation as no explanation", async () => {
    vi.mocked(getServerSession).mockResolvedValue(owner as never)
    vi.mocked(prisma.alert.findUnique).mockResolvedValue({
      id: "a1",
      store: { accountId: "acct-A" },
    } as never)
    vi.mocked(prisma.alert.update).mockResolvedValue({} as never)

    await acknowledgeAlert({ alertId: "a1", explanation: "   " })
    expect(prisma.alert.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "ACKNOWLEDGED", explanation: null }),
      }),
    )
  })

  it("dismisses without recording an explanation", async () => {
    vi.mocked(getServerSession).mockResolvedValue(owner as never)
    vi.mocked(prisma.alert.findUnique).mockResolvedValue({
      id: "a1",
      store: { accountId: "acct-A" },
    } as never)
    vi.mocked(prisma.alert.update).mockResolvedValue({} as never)

    await dismissAlert({ alertId: "a1" })
    expect(prisma.alert.update).toHaveBeenLastCalledWith({
      where: { id: "a1" },
      data: { status: "DISMISSED", acknowledgedAt: expect.any(Date) },
    })
  })
  // Same after-write as the row and bulk closes: both inbox pages, and the
  // rail's cached count. It used to be the desk page only.
  it.each([
    ["acknowledge", () => acknowledgeAlert({ alertId: "a1" })],
    ["dismiss", () => dismissAlert({ alertId: "a1" })],
  ])("%s revalidates both inbox pages and busts the account's alerts tag", async (_how, run) => {
    vi.mocked(getServerSession).mockResolvedValue(owner as never)
    vi.mocked(prisma.alert.findUnique).mockResolvedValue({
      id: "a1",
      store: { accountId: "acct-A" },
    } as never)
    vi.mocked(prisma.alert.update).mockResolvedValue({} as never)

    expect(await run()).toEqual({ ok: true })
    const paths = vi.mocked(revalidatePath).mock.calls.map((c) => c[0])
    expect(paths).toEqual(expect.arrayContaining(["/dashboard/alerts", "/m/alerts"]))
    expect(bustTags).toHaveBeenCalledWith([alertsCacheTag("acct-A")])
  })

  it("revalidates nothing when the alert is on another account", async () => {
    vi.mocked(getServerSession).mockResolvedValue(owner as never)
    vi.mocked(prisma.alert.findUnique).mockResolvedValue({
      id: "a1",
      store: { accountId: "acct-OTHER" },
    } as never)
    await dismissAlert({ alertId: "a1" })
    expect(revalidatePath).not.toHaveBeenCalled()
    expect(bustTags).not.toHaveBeenCalled()
  })
})

describe("clearOpenAlerts / reopenAlerts", () => {
  it("refuses a non-owner and writes nothing", async () => {
    vi.mocked(getServerSession).mockResolvedValue({
      user: { id: "u2", accountId: "acct-A", role: "VIEWER" },
    } as never)
    expect(await clearOpenAlerts()).toEqual({ ok: false, error: "unauthorized" })
    expect(await reopenAlerts({ ids: ["a1"], at: new Date().toISOString() })).toEqual({
      ok: false,
      error: "unauthorized",
    })
    expect(prisma.alert.updateManyAndReturn).not.toHaveBeenCalled()
    expect(prisma.alert.updateMany).not.toHaveBeenCalled()
  })

  it("acknowledges the open alerts in the reader's view with one stamp", async () => {
    vi.mocked(getServerSession).mockResolvedValue(owner as never)
    vi.mocked(prisma.alert.findMany).mockResolvedValue([{ id: "a1" }, { id: "a2" }] as never)
    // a2 was closed by someone else between the read and the write.
    vi.mocked(prisma.alert.updateManyAndReturn).mockResolvedValue([{ id: "a1" }] as never)

    const result = await clearOpenAlerts({
      storeId: "s1",
      severities: ["CRITICAL"],
      sources: ["PRICE_DELTA"],
      search: " beef ",
    })
    // Only what the write changed comes back, so Undo cannot reopen a2.
    expect(result).toEqual({ ok: true, ids: ["a1"], at: expect.any(String) })

    const where = vi.mocked(prisma.alert.findMany).mock.calls[0][0]!.where as Record<string, unknown>
    expect(where).toMatchObject({
      storeId: { in: ["s1"] },
      store: { accountId: "acct-A" },
      status: "OPEN",
      severity: { in: ["CRITICAL"] },
      source: { in: ["PRICE_DELTA"] },
      title: { contains: "beef", mode: "insensitive" },
    })
    expect(where.occurredOn).toEqual({ gte: expect.any(Date) })

    const write = vi.mocked(prisma.alert.updateManyAndReturn).mock.calls[0][0] as {
      where: unknown
      data: { status: string; acknowledgedAt: Date }
    }
    expect(write.where).toEqual({
      id: { in: ["a1", "a2"] },
      store: { accountId: "acct-A" },
      status: "OPEN",
    })
    // Seen, not "never show me this again".
    expect(write.data.status).toBe("ACKNOWLEDGED")
    expect(write.data.acknowledgedAt.toISOString()).toBe((result as { at: string }).at)
  })

  it("clears only the ids the page passed, still inside the account", async () => {
    vi.mocked(getServerSession).mockResolvedValue(owner as never)
    vi.mocked(prisma.alert.findMany).mockResolvedValue([] as never)

    expect(await clearOpenAlerts({ ids: ["a9"] })).toMatchObject({ ok: true, ids: [] })
    const where = vi.mocked(prisma.alert.findMany).mock.calls[0][0]!.where as Record<string, unknown>
    expect(where).toMatchObject({ id: { in: ["a9"] }, store: { accountId: "acct-A" }, status: "OPEN" })
    expect(prisma.alert.updateManyAndReturn).not.toHaveBeenCalled()
  })

  it("falls back to every account store when the storeId is someone else's", async () => {
    vi.mocked(getServerSession).mockResolvedValue(owner as never)
    vi.mocked(prisma.alert.findMany).mockResolvedValue([] as never)

    await clearOpenAlerts({ storeId: "s-other" })
    const where = vi.mocked(prisma.alert.findMany).mock.calls[0][0]!.where as Record<string, unknown>
    expect(where.storeId).toEqual({ in: ["s1"] })
  })

  it("undo reopens only what that clear wrote, inside the account", async () => {
    vi.mocked(getServerSession).mockResolvedValue(owner as never)
    vi.mocked(prisma.alert.updateMany).mockResolvedValue({ count: 2 } as never)
    const at = "2026-11-03T21:00:00.000Z"

    expect(await reopenAlerts({ ids: ["a1", "a2"], at })).toEqual({ ok: true, reopened: 2 })
    expect(prisma.alert.updateMany).toHaveBeenCalledWith({
      where: {
        id: { in: ["a1", "a2"] },
        store: { accountId: "acct-A" },
        status: "ACKNOWLEDGED",
        acknowledgedAt: new Date(at),
        explanation: null,
      },
      data: { status: "OPEN", acknowledgedAt: null },
    })
  })

  it("refuses an undo without a valid stamp", async () => {
    vi.mocked(getServerSession).mockResolvedValue(owner as never)
    expect(await reopenAlerts({ ids: ["a1"], at: "nope" })).toEqual({ ok: false, error: "invalid" })
    expect(prisma.alert.updateMany).not.toHaveBeenCalled()
  })
})

describe("closeAlerts (one save for a whole inbox row)", () => {
  beforeEach(() => {
    vi.mocked(prisma.$transaction).mockImplementation((async (fn: (tx: typeof prisma) => unknown) =>
      fn(prisma)) as never)
  })

  it("refuses a non-owner and writes nothing", async () => {
    vi.mocked(getServerSession).mockResolvedValue({
      user: { id: "u2", accountId: "acct-A", role: "VIEWER" },
    } as never)
    expect(await closeAlerts({ ids: ["a1"], how: "dismiss" })).toEqual({ ok: false, error: "unauthorized" })
    expect(prisma.alert.updateMany).not.toHaveBeenCalled()
  })

  it("closes every alert in one write, inside the account", async () => {
    vi.mocked(getServerSession).mockResolvedValue(owner as never)
    vi.mocked(prisma.alert.count).mockResolvedValue(3 as never)
    const res = await closeAlerts({ ids: ["a1", "a2", "a3"], how: "acknowledge", explanation: " supplier late " })
    expect(res).toEqual({ ok: true })
    expect(prisma.alert.updateMany).toHaveBeenCalledTimes(1)
    const arg = vi.mocked(prisma.alert.updateMany).mock.calls[0][0] as {
      where: unknown
      data: { status: string; explanation: string | null }
    }
    expect(arg.where).toEqual({ id: { in: ["a1", "a2", "a3"] }, store: { accountId: "acct-A" } })
    expect(arg.data.status).toBe("EXPLAINED")
    expect(arg.data.explanation).toBe("supplier late")
  })

  it("dismisses without an explanation", async () => {
    vi.mocked(getServerSession).mockResolvedValue(owner as never)
    vi.mocked(prisma.alert.count).mockResolvedValue(1 as never)
    await closeAlerts({ ids: ["a1"], how: "dismiss", explanation: "ignored" })
    const arg = vi.mocked(prisma.alert.updateMany).mock.calls[0][0] as { data: Record<string, unknown> }
    expect(arg.data.status).toBe("DISMISSED")
    expect(arg.data).not.toHaveProperty("explanation")
  })

  it("changes nothing when any id is missing or in another account", async () => {
    vi.mocked(getServerSession).mockResolvedValue(owner as never)
    vi.mocked(prisma.alert.count).mockResolvedValue(1 as never)
    expect(await closeAlerts({ ids: ["a1", "other-account"], how: "dismiss" })).toEqual({
      ok: false,
      error: "not_found",
    })
    expect(prisma.alert.updateMany).not.toHaveBeenCalled()
  })
})
