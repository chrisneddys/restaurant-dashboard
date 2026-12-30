/**
 * The weekly inventory email's route: who may call it, the dry run, the
 * Monday-morning window, once per account and week, and the forced manual
 * send to one address. The email itself is tests/lib/inventory/weekly-email.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("next-auth", () => ({ getServerSession: vi.fn(async () => null) }))
vi.mock("@/lib/auth", () => ({ authOptions: {}, hasOwnerAccess: (role: string) => role === "OWNER" }))
vi.mock("@/lib/rate-limit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/rate-limit")>()),
  rateLimit: vi.fn(async () => null),
}))
vi.mock("@/lib/prisma", () => ({
  prisma: { jobRun: { findMany: vi.fn() }, account: { findMany: vi.fn() } },
}))
vi.mock("@/lib/checks/email", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/checks/email")>()),
  sendEmail: vi.fn(async () => ({ ok: true })),
}))
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }))
vi.mock("@/lib/monitoring/job-run", () => ({
  withJobRun: vi.fn(async (_n: string, _o: unknown, fn: (c: { addRows: (n: number) => void }) => unknown) => fn({ addRows: vi.fn() })),
}))
vi.mock("@/lib/counter/adapters/inventory-plain", () => ({
  loadLatestBoard: vi.fn(),
  loadFinished: vi.fn(async () => []),
  listOf: vi.fn(() => []),
  figsOf: vi.fn(),
  // Moves between stores: no question was answered No, and the sample board asks none.
  loadDismissed: vi.fn(async () => new Set<string>()),
  boardHints: vi.fn(() => []),
}))
vi.mock("@/lib/counter/adapters/count", () => ({ countItems: vi.fn(async () => []) }))
vi.mock("@/lib/counter/adapters/item-flow", () => ({ loadFlowWeeks: vi.fn(async () => new Map()) }))

import type { NextRequest } from "next/server"
import { getServerSession } from "next-auth"
import { prisma } from "@/lib/prisma"
import { sendEmail } from "@/lib/checks/email"
import { logger } from "@/lib/logger"
import { withJobRun } from "@/lib/monitoring/job-run"
import { loadLatestBoard } from "@/lib/counter/adapters/inventory-plain"
import { GET, POST } from "@/app/api/cron/inventory-email/route"
import { MONDAY_9AM, sampleBoard } from "../lib/inventory/fixtures/weekly-email-board"

const SECRET = "test-cron-secret"
const req = (query = "", auth: string | null = `Bearer ${SECRET}`) =>
  new Request(`http://test.local/api/cron/inventory-email${query}`, {
    method: "POST",
    headers: auth ? { authorization: auth } : {},
  }) as unknown as NextRequest

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(MONDAY_9AM)
  process.env.CRON_SECRET = SECRET
  process.env.NEXTAUTH_URL = "https://dash.example.test"
  delete process.env.INVENTORY_EMAIL_TO
  vi.mocked(prisma.account.findMany).mockResolvedValue([{ id: "a1" }] as never)
  vi.mocked(prisma.jobRun.findMany).mockResolvedValue([])
  vi.mocked(loadLatestBoard).mockResolvedValue(sampleBoard())
})

afterEach(() => {
  vi.useRealTimers()
})

describe("auth", () => {
  it("refuses a call with no bearer and no session", async () => {
    const res = await POST(req("", null))
    expect(res.status).toBe(401)
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it("refuses a wrong bearer, a dry run included", async () => {
    expect((await POST(req("?dry=1", "Bearer nope"))).status).toBe(401)
    expect((await GET(req("?dry=1", "Bearer nope"))).status).toBe(401)
  })

  it("refuses a signed-in user who is not an owner", async () => {
    vi.mocked(getServerSession).mockResolvedValueOnce({ user: { role: "VIEWER", accountId: "a1" } } as never)
    expect((await POST(req("?dry=1", null))).status).toBe(403)
  })

  it("keeps an owner to their own account, whatever ?account= says", async () => {
    vi.mocked(getServerSession).mockResolvedValueOnce({ user: { role: "OWNER", accountId: "mine" } } as never)
    const body = await (await GET(req("?dry=1&account=theirs", null))).json()
    expect(body.emails.map((e: { accountId: string }) => e.accountId)).toEqual(["mine"])
    expect(loadLatestBoard).toHaveBeenCalledWith("mine")
    expect(loadLatestBoard).not.toHaveBeenCalledWith("theirs")
  })
})

describe("dry run", () => {
  it("answers the subject and HTML and sends nothing, at any hour", async () => {
    vi.setSystemTime(new Date("2026-12-18T20:00:00Z")) // Friday
    const body = await (await POST(req("?dry=1"))).json()
    expect(body.dry).toBe(true)
    expect(body.emails[0].subject).toBe("Inventory for the week ending Sun Dec 13")
    expect(body.emails[0].html).toContain("About $529 of food is missing")
    expect(body.to).toEqual(["chris@chrisneddys.com"])
    expect(sendEmail).not.toHaveBeenCalled()
    expect(withJobRun).not.toHaveBeenCalled()
  })

  it("can show the email as a page", async () => {
    const res = await GET(req("?dry=1&view=html"))
    expect(res.headers.get("content-type")).toContain("text/html")
    expect(await res.text()).toContain("<!DOCTYPE html>")
  })

  it("will not send on a GET", async () => {
    expect((await GET(req(""))).status).toBe(405)
    expect(sendEmail).not.toHaveBeenCalled()
  })
})

describe("the scheduled send", () => {
  it("sends each account's email to the list, recorded with the account and week", async () => {
    process.env.INVENTORY_EMAIL_TO = "one@example.com, two@example.com"
    const body = await (await POST(req())).json()
    expect(body.results).toEqual([{ accountId: "a1", sent: true, to: 2 }])
    const mail = vi.mocked(sendEmail).mock.calls[0][0]
    expect(mail.to).toEqual(["one@example.com", "two@example.com"])
    expect(mail.subject).toBe("Inventory for the week ending Sun Dec 13")
    expect(vi.mocked(withJobRun).mock.calls[0][1]).toMatchObject({ metadata: { accountId: "a1", week: "2026-12-07", forced: false } })
  })

  it("sends nothing before Monday 8:00 am or from Wednesday 4:00 am, without a database read", async () => {
    for (const at of ["2026-12-14T15:30:00Z", "2026-12-16T12:00:00Z", "2026-12-18T20:00:00Z"]) {
      vi.setSystemTime(new Date(at))
      const body = await (await POST(req())).json()
      expect(body.skipped).toBe("outside-window")
    }
    expect(sendEmail).not.toHaveBeenCalled()
    expect(prisma.jobRun.findMany).not.toHaveBeenCalled()
  })

  it("sends once per account and week, however often it is called", async () => {
    vi.mocked(prisma.jobRun.findMany).mockResolvedValue([
      { status: "SUCCESS", startedAt: new Date("2026-12-14T16:07:00Z"), metadata: { accountId: "a1", week: "2026-12-07", forced: false } },
    ] as never)
    const body = await (await POST(req())).json()
    expect(body.skipped).toBe("already-sent")
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it("still sends to an account whose email has not gone, and not to one whose has", async () => {
    vi.mocked(prisma.account.findMany).mockResolvedValue([{ id: "a1" }, { id: "a2" }] as never)
    vi.mocked(prisma.jobRun.findMany).mockResolvedValue([
      { status: "SUCCESS", startedAt: new Date("2026-12-14T16:07:00Z"), metadata: { accountId: "a1", week: "2026-12-07" } },
      { status: "SUCCESS", startedAt: new Date("2026-12-14T16:30:00Z"), metadata: { accountId: "a2", week: "2026-12-07", forced: true } },
    ] as never)
    const body = await (await POST(req())).json()
    expect(body.results.map((r: { accountId: string }) => r.accountId)).toEqual(["a2"])
    expect(sendEmail).toHaveBeenCalledTimes(1)
  })

  it("skips an account that has never finished an inventory, and still mails one whose stores missed last week", async () => {
    await POST(req())
    // One read: accounts with an active store AND a finished inventory at some store, ever.
    const where = vi.mocked(prisma.account.findMany).mock.calls[0][0]!.where
    expect(where).toEqual({
      AND: [
        { stores: { some: { isActive: true } } },
        { stores: { some: { stockCounts: { some: { status: "COMPLETED" } } } } },
      ],
    })
    // A demo account the read leaves out gets nothing.
    vi.clearAllMocks()
    vi.mocked(prisma.account.findMany).mockResolvedValue([])
    vi.mocked(prisma.jobRun.findMany).mockResolvedValue([])
    const body = await (await POST(req())).json()
    expect(body.skipped).toBe("already-sent")
    expect(sendEmail).not.toHaveBeenCalled()
    // An account with no store done last week (Van Nuys in the sample) still gets it, saying so.
    vi.mocked(prisma.account.findMany).mockResolvedValue([{ id: "a1" }] as never)
    vi.mocked(loadLatestBoard).mockResolvedValue(sampleBoard())
    await POST(req())
    expect(vi.mocked(sendEmail).mock.calls[0][0].text).toContain("Van Nuys has not done last week's inventory yet.")
  })

  it("names the accounts asked for through the same read, so a named demo account is skipped too", async () => {
    await POST(req("?account=a9"))
    expect(vi.mocked(prisma.account.findMany).mock.calls[0][0]!.where).toMatchObject({ id: { in: ["a9"] } })
  })

  it("reports a refused send instead of claiming it went", async () => {
    vi.mocked(sendEmail).mockResolvedValueOnce({ ok: false, reason: "Email isn't set up for the dashboard yet" })
    const res = await POST(req())
    // The GitHub job goes red on it, and it reaches the live-error list.
    expect(res.status).toBe(500)
    expect((await res.json()).results).toEqual([{ accountId: "a1", sent: false, failed: true, reason: "Email isn't set up for the dashboard yet" }])
    expect(logger.error).toHaveBeenCalledWith("[inventory.weekly-email] not sent", expect.any(Error))
  })

  it("names the week's email so a second try is not a second email, and leaves a forced one unnamed", async () => {
    await POST(req())
    await POST(req("?force=1&to=owner@example.com"))
    expect(vi.mocked(sendEmail).mock.calls.map(([m]) => m.once)).toEqual(["inventory.weekly-email/a1/2026-12-07", undefined])
  })
})

describe("a forced send", () => {
  it("goes to the one address given, outside the window and after the week's email went", async () => {
    vi.setSystemTime(new Date("2026-12-17T20:00:00Z")) // Thursday
    vi.mocked(prisma.jobRun.findMany).mockResolvedValue([
      { status: "SUCCESS", startedAt: new Date("2026-12-14T16:07:00Z"), metadata: { accountId: "a1", week: "2026-12-07" } },
    ] as never)
    const body = await (await POST(req("?force=1&to=owner@example.com"))).json()
    expect(body).toMatchObject({ forced: true, week: "2026-12-07", results: [{ accountId: "a1", sent: true, to: 1 }] })
    expect(vi.mocked(sendEmail).mock.calls[0][0].to).toEqual(["owner@example.com"])
    expect(vi.mocked(withJobRun).mock.calls[0][1]).toMatchObject({ metadata: { forced: true } })
  })

  it("needs one valid address", async () => {
    expect((await POST(req("?force=1"))).status).toBe(400)
    expect((await POST(req("?force=1&to=a@x.com,b@y.com"))).status).toBe(400)
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it("still needs auth", async () => {
    expect((await POST(req("?force=1&to=owner@example.com", null))).status).toBe(401)
    expect(sendEmail).not.toHaveBeenCalled()
  })
})
