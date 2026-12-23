// #383: the owner's Harri sign-in countdown email, once a day from day 22.

import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/lib/cron-auth", () => ({
  withCronAuth: (h: (req: unknown, ctx: { fromCron: boolean }) => Promise<Response>) =>
    (req: unknown) => h(req, { fromCron: true }),
}))
vi.mock("@/lib/prisma", () => ({
  prisma: { jobRun: { findFirst: vi.fn() }, account: { findMany: vi.fn() } },
}))
vi.mock("@/lib/checks/email", () => ({ sendEmail: vi.fn(async () => ({ ok: true })) }))
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn() } }))
vi.mock("@/lib/monitoring/job-run", () => ({
  findRecentSuccess: vi.fn(async () => null),
  withJobRun: vi.fn(async (_n: string, _o: unknown, fn: (c: { addRows: (n: number) => void }) => unknown) => fn({ addRows: vi.fn() })),
}))

import { prisma } from "@/lib/prisma"
import { sendEmail } from "@/lib/checks/email"
import { findRecentSuccess } from "@/lib/monitoring/job-run"
import { POST } from "@/app/api/cron/harri/signin-reminder/route"

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString()

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(prisma.account.findMany).mockResolvedValue([{ id: "a1", checkReportEmails: ["owner@example.com"] }] as never)
})

describe("POST /api/cron/harri/signin-reminder", () => {
  it("emails the owner's report addresses from day 22", async () => {
    vi.mocked(prisma.jobRun.findFirst).mockResolvedValue({ metadata: { renewedAt: daysAgo(25.5) } } as never)
    const body = await (await POST({} as never)).json()
    expect(body).toMatchObject({ sent: true, words: "Harri sign-in: 5 days left" })
    const mail = vi.mocked(sendEmail).mock.calls[0][0]
    expect(mail.to).toEqual(["owner@example.com"])
    expect(mail.subject).toBe("Labor numbers stop updating in 5 days")
  })

  it("sends each account its own email", async () => {
    vi.mocked(prisma.jobRun.findFirst).mockResolvedValue({ metadata: { renewedAt: daysAgo(25.5) } } as never)
    vi.mocked(prisma.account.findMany).mockResolvedValue([
      { id: "a1", checkReportEmails: ["one@example.com"] },
      { id: "a2", checkReportEmails: ["two@example.com"] },
    ] as never)
    await POST({} as never)
    expect(vi.mocked(sendEmail).mock.calls.map((c) => c[0].to)).toEqual([["one@example.com"], ["two@example.com"]])
  })

  it("sends nothing before day 22", async () => {
    vi.mocked(prisma.jobRun.findFirst).mockResolvedValue({ metadata: { renewedAt: daysAgo(5) } } as never)
    const body = await (await POST({} as never)).json()
    expect(body.sent).toBe(false)
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it("sends at most once a day", async () => {
    vi.mocked(prisma.jobRun.findFirst).mockResolvedValue({ metadata: { renewedAt: daysAgo(25) } } as never)
    vi.mocked(findRecentSuccess).mockResolvedValueOnce({ id: "r", startedAt: new Date(), metadata: null })
    const body = await (await POST({} as never)).json()
    expect(body).toMatchObject({ sent: false, reason: "already emailed today" })
    expect(sendEmail).not.toHaveBeenCalled()
  })
})
