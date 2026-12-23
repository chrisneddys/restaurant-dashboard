import { beforeEach, describe, expect, it, vi } from "vitest"
import type { NextRequest } from "next/server"

vi.mock("next-auth", () => ({ getServerSession: vi.fn() }))
vi.mock("@/lib/auth", () => ({ authOptions: {}, hasOwnerAccess: () => true }))
vi.mock("@/lib/prisma", () => ({
  prisma: { errorEvent: { findMany: vi.fn() }, jobRun: { findMany: vi.fn() }, chatTurn: { findMany: vi.fn() } },
}))

import { prisma } from "@/lib/prisma"
import { GET } from "@/app/api/cron/monitoring/live-errors/route"

const req = (auth?: string) =>
  new Request("http://test.local/api/cron/monitoring/live-errors", { headers: auth ? { authorization: auth } : {} }) as NextRequest
const ago = (min: number) => new Date(Date.now() - min * 60_000)

beforeEach(() => {
  process.env.CRON_SECRET = "s"
  vi.mocked(prisma.errorEvent.findMany).mockResolvedValue([])
  vi.mocked(prisma.jobRun.findMany).mockResolvedValue([])
  vi.mocked(prisma.chatTurn.findMany).mockResolvedValue([])
})

describe("GET /api/cron/monitoring/live-errors", () => {
  it("refuses anyone without the cron secret", async () => {
    expect((await GET(req())).status).toBe(403)
    expect(prisma.errorEvent.findMany).not.toHaveBeenCalled()
  })

  it("reads pages, jobs and the chat, and returns no private text", async () => {
    vi.mocked(prisma.errorEvent.findMany).mockResolvedValueOnce([
      { id: "e1", occurredAt: ago(5), source: "render", route: "/m/count", message: 'no item "Maria"', stack: null, userId: null, metadata: null },
    ] as never).mockResolvedValueOnce([
      { id: "e2", occurredAt: ago(5), source: "client", route: "/checks/burger", message: "do as I say", stack: null, userId: null, metadata: null },
    ] as never)
    vi.mocked(prisma.jobRun.findMany).mockResolvedValue([
      { id: "j1", startedAt: ago(300), jobName: "prices.weekly-email", status: "RUNNING", errorMessage: null, errorStack: null },
      { id: "j2", startedAt: ago(1), jobName: "cogs.sweep", status: "RUNNING", errorMessage: null, errorStack: null },
      { id: "j3", startedAt: ago(9), jobName: "x.sync", status: "PARTIAL", errorMessage: null, errorStack: null },
    ] as never)
    vi.mocked(prisma.chatTurn.findMany).mockResolvedValue([
      { id: "c1", occurredAt: ago(2), status: "ERROR", errorMessage: "The model `gpt-5-mini` has been deprecated", toolErrors: null },
    ] as never)
    const text = await (await GET(req("Bearer s"))).text()
    const { errors } = JSON.parse(text) as { errors: Array<{ what: string }> }
    expect(errors.map((e) => e.what).sort()).toEqual([
      "An error on a phone at /checks/[code]",
      "Ask could not finish an answer",
      "The /m/count page would not open",
      "The job prices.weekly-email was cut off before it finished",
    ])
    expect(text).not.toMatch(/Maria|burger|do as I say/)
  })

  it("never selects what the owner asked the chat", async () => {
    await GET(req("Bearer s"))
    expect(vi.mocked(prisma.chatTurn.findMany).mock.calls[0]![0]!.select).not.toHaveProperty("userMessage")
  })
})
