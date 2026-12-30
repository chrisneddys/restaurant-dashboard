/**
 * The weekly price email's route: who may call it, the dry run (no web
 * look-up), the Monday-morning window, once per account and week, and the
 * forced manual send. The email itself is tests/lib/price-watch/email.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("next-auth", () => ({ getServerSession: vi.fn(async () => null) }))
vi.mock("@/lib/auth", () => ({ authOptions: {}, hasOwnerAccess: (role: string) => role === "OWNER" }))
vi.mock("@/lib/rate-limit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/rate-limit")>()),
  rateLimit: vi.fn(async () => null),
}))
vi.mock("@/lib/prisma", () => ({
  prisma: { countItem: { findMany: vi.fn(async () => []) }, jobRun: { findMany: vi.fn() }, account: { findMany: vi.fn() }, invoiceLineItem: { findMany: vi.fn() } },
}))
vi.mock("@/lib/checks/email", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/checks/email")>()),
  sendEmail: vi.fn(async () => ({ ok: true })),
}))
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }))
vi.mock("@/lib/monitoring/job-run", () => ({
  withJobRun: vi.fn(async (_n: string, _o: unknown, fn: (c: { addRows: (n: number) => void }) => unknown) => fn({ addRows: vi.fn() })),
}))
vi.mock("@/lib/counter/price-move", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/counter/price-move")>()),
  loadPriceMoves: vi.fn(),
}))
vi.mock("@/lib/price-watch/research", () => ({ researchListings: vi.fn(async () => new Map()) }))
// The inventory email's send module is imported for `emailAccounts`; its page loaders are not needed here.
vi.mock("@/lib/counter/adapters/inventory-plain", () => ({}))
vi.mock("@/lib/counter/adapters/count", () => ({}))
vi.mock("@/lib/counter/adapters/item-flow", () => ({}))

import type { NextRequest } from "next/server"
import { getServerSession } from "next-auth"
import { prisma } from "@/lib/prisma"
import { sendEmail } from "@/lib/checks/email"
import { withJobRun } from "@/lib/monitoring/job-run"
import { loadPriceMoves, type PriceMove } from "@/lib/counter/price-move"
import { researchListings } from "@/lib/price-watch/research"
import { GET, POST } from "@/app/api/cron/price-watch-email/route"

const SECRET = "test-cron-secret"
const MONDAY_9AM = new Date("2026-12-14T17:00:00Z")
const req = (query = "", auth: string | null = `Bearer ${SECRET}`) =>
  new Request(`http://test.local/api/cron/price-watch-email${query}`, { method: "POST", headers: auth ? { authorization: auth } : {} }) as unknown as NextRequest

const rolls: PriceMove = {
  id: "i1", name: "Potato rolls", recipeUnit: "each", recipes: 3, latest: 0.35, latestAt: new Date("2026-12-10"), setAside: [], baseline: 0.3,
  move: 0.35 / 0.3 - 1, volume30: 20_000, impact30: 1000, held: false, readings: [], packVaries: false,
}
const moves = (list: PriceMove[]) => ({ moves: new Map(list.map((m) => [m.id, m])), unpriceable: 0, totalCanonicals: list.length })

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(MONDAY_9AM)
  process.env.CRON_SECRET = SECRET
  process.env.NEXTAUTH_URL = "https://dash.example.test"
  delete process.env.PRICE_WATCH_EMAIL_TO
  vi.mocked(prisma.account.findMany).mockResolvedValue([{ id: "a1" }] as never)
  vi.mocked(prisma.jobRun.findMany).mockResolvedValue([])
  vi.mocked(prisma.invoiceLineItem.findMany).mockResolvedValue([
    { canonicalIngredientId: "i1", productName: "ROLL POTATO 3.5", invoice: { vendorName: "Sysco" } },
    { canonicalIngredientId: "i1", productName: "OLDER NAME", invoice: { vendorName: "Other" } },
  ] as never)
  vi.mocked(loadPriceMoves).mockResolvedValue(moves([rolls]))
})

afterEach(() => {
  vi.useRealTimers()
})

describe("auth", () => {
  it("refuses a call with no bearer, a wrong bearer, and a user who is not an owner", async () => {
    expect((await POST(req("", null))).status).toBe(401)
    expect((await GET(req("?dry=1", "Bearer nope"))).status).toBe(401)
    vi.mocked(getServerSession).mockResolvedValueOnce({ user: { role: "VIEWER", accountId: "a1" } } as never)
    expect((await POST(req("?dry=1", null))).status).toBe(403)
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it("keeps an owner to their own account, whatever ?account= says", async () => {
    vi.mocked(getServerSession).mockResolvedValueOnce({ user: { role: "OWNER", accountId: "mine" } } as never)
    const body = await (await GET(req("?dry=1&account=theirs", null))).json()
    expect(body.emails.map((e: { accountId: string }) => e.accountId)).toEqual(["mine"])
    expect(vi.mocked(loadPriceMoves).mock.calls.map((c) => c[0].accountId)).toEqual(["mine"])
  })
})

describe("dry run", () => {
  it("answers the email, sends nothing and looks nothing up on the web, at any hour", async () => {
    vi.setSystemTime(new Date("2026-12-18T20:00:00Z")) // Friday
    const body = await (await POST(req("?dry=1"))).json()
    expect(body.emails[0].subject).toBe("Price watch: 1 price went up, $1,000 more a month")
    expect(body.emails[0].html).toContain("Sysco")
    expect(body.emails[0].html).toContain("ROLL POTATO 3.5")
    expect(body.to).toEqual(["chris@chrisneddys.com"])
    expect(sendEmail).not.toHaveBeenCalled()
    expect(withJobRun).not.toHaveBeenCalled()
    expect(researchListings).not.toHaveBeenCalled()
  })

  it("can show the email as a page, and will not send on a GET", async () => {
    const res = await GET(req("?dry=1&view=html"))
    expect(res.headers.get("content-type")).toContain("text/html")
    expect((await GET(req(""))).status).toBe(405)
  })
})

describe("the scheduled send", () => {
  it("sends with the vendor and the listing found, recorded with the account and week", async () => {
    process.env.PRICE_WATCH_EMAIL_TO = "one@example.com"
    vi.mocked(researchListings).mockResolvedValueOnce(new Map([["i1", { seller: "Shop", price: "$34.41 a case", url: "https://shop.example/p" }]]))
    const body = await (await POST(req())).json()
    expect(body.results).toEqual([{ accountId: "a1", sent: true, to: 1 }])
    const mail = vi.mocked(sendEmail).mock.calls[0][0]
    expect(mail.to).toEqual(["one@example.com"])
    expect(mail.html).toContain("https://shop.example/p")
    expect(vi.mocked(withJobRun).mock.calls[0][0]).toBe("prices.weekly-email")
    expect(vi.mocked(withJobRun).mock.calls[0][1]).toMatchObject({ metadata: { accountId: "a1", week: "2026-12-07", forced: false } })
    // The vendor read is one query, bounded to the items shown in full and the account.
    expect(prisma.invoiceLineItem.findMany).toHaveBeenCalledTimes(1)
    expect(vi.mocked(prisma.invoiceLineItem.findMany).mock.calls[0][0]!.where).toMatchObject({
      canonicalIngredientId: { in: ["i1"] }, invoice: { accountId: "a1" },
    })
  })

  it("sends nothing outside Monday 8:00 am to Wednesday 4:00 am, without a database read", async () => {
    for (const at of ["2026-12-14T15:30:00Z", "2026-12-16T12:00:00Z", "2026-12-18T20:00:00Z"]) {
      vi.setSystemTime(new Date(at))
      expect((await (await POST(req())).json()).skipped).toBe("outside-window")
    }
    expect(sendEmail).not.toHaveBeenCalled()
    expect(prisma.jobRun.findMany).not.toHaveBeenCalled()
  })

  it("sends once per account and week, and a forced send does not count as that", async () => {
    vi.mocked(prisma.jobRun.findMany).mockResolvedValue([
      { status: "SUCCESS", startedAt: new Date("2026-12-14T16:07:00Z"), metadata: { accountId: "a1", week: "2026-12-07", forced: true } },
    ] as never)
    expect((await (await POST(req())).json()).results).toHaveLength(1)
    vi.mocked(prisma.jobRun.findMany).mockResolvedValue([
      { status: "SUCCESS", startedAt: new Date("2026-12-14T16:07:00Z"), metadata: { accountId: "a1", week: "2026-12-07" } },
    ] as never)
    expect((await (await POST(req())).json()).skipped).toBe("already-sent")
    expect(sendEmail).toHaveBeenCalledTimes(1)
  })

  it("mails nothing to an account with no priced item, and reports a refused send", async () => {
    vi.mocked(loadPriceMoves).mockResolvedValueOnce(moves([]))
    const none = await POST(req())
    expect(none.status).toBe(200)
    expect((await none.json()).results).toEqual([{ accountId: "a1", sent: false, reason: "no priced items" }])
    vi.mocked(sendEmail).mockResolvedValueOnce({ ok: false, reason: "Email isn't set up for the dashboard yet" })
    const refused = await POST(req())
    expect(refused.status).toBe(500)
    expect((await refused.json()).results).toEqual([{ accountId: "a1", sent: false, failed: true, reason: "Email isn't set up for the dashboard yet" }])
  })
})

describe("a forced send", () => {
  it("goes to the one address given, any day, and needs an address", async () => {
    vi.setSystemTime(new Date("2026-12-17T20:00:00Z")) // Thursday
    const body = await (await POST(req("?force=1&to=me@example.com"))).json()
    expect(body.results).toEqual([{ accountId: "a1", sent: true, to: 1 }])
    expect(vi.mocked(sendEmail).mock.calls[0][0].to).toEqual(["me@example.com"])
    expect(vi.mocked(withJobRun).mock.calls[0][1]).toMatchObject({ metadata: { forced: true } })
    expect((await POST(req("?force=1"))).status).toBe(400)
  })
})
