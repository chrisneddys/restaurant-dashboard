/** `sendEmail`'s name for a message, and the check report that uses it to try twice. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const db = vi.hoisted(() => ({ checkSubmission: { findUnique: vi.fn() } }))
vi.mock("@/lib/prisma", () => ({ prisma: db }))
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }))

import { sendEmail } from "@/lib/checks/email"
import { sendCheckReport } from "@/lib/checks/report"
import { logger } from "@/lib/logger"

const http = vi.fn()
const reply = (status: number, name = "") => new Response(JSON.stringify({ name }), { status })
const mail = { to: ["owner@example.com"], subject: "s", text: "t", html: "h" }
const nameSent = (call: number) => (http.mock.calls[call][1].headers as Record<string, string>)["Idempotency-Key"]

beforeEach(() => {
  vi.clearAllMocks()
  http.mockReset()
  vi.stubGlobal("fetch", http)
  vi.stubEnv("RESEND_API_KEY", "k")
  vi.stubEnv("EMAIL_FROM", "from@example.com")
  vi.spyOn(console, "warn").mockImplementation(() => {})
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe("a named email", () => {
  it("carries its name, and an unnamed one carries none", async () => {
    http.mockImplementation(async () => reply(200))
    await sendEmail({ ...mail, once: "job/a1/2026-12-21" })
    await sendEmail(mail)
    expect([nameSent(0), nameSent(1)]).toEqual(["job/a1/2026-12-21", undefined])
  })

  it("counts as sent when the first try went out with other words, and not while one is still going", async () => {
    http.mockImplementationOnce(async () => reply(409, "invalid_idempotent_request"))
    expect(await sendEmail({ ...mail, once: "n" })).toEqual({ ok: true })
    http.mockImplementationOnce(async () => reply(409, "concurrent_idempotent_requests"))
    expect((await sendEmail({ ...mail, once: "n" })).ok).toBe(false)
  })
})

describe("the check report", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout"] })
    db.checkSubmission.findUnique.mockResolvedValue({
      storeId: "s1", kind: "MORNING", businessDate: new Date("2026-12-29T00:00:00Z"), crewName: "Ana", submittedAt: new Date("2026-12-29T18:00:00Z"),
      lateMinutes: 0, content: { sections: [] }, autoClosed: false,
      template: { opensAtMin: 540, submitFromMin: null, dueAtMin: 660, dueByWeekday: null, graceMin: 0, thanksgivingOff: false, thanksgivingOpensMin: null, thanksgivingDueMin: null },
      _count: { photos: 0 }, store: { name: "Hollywood", account: { checkReportEmails: ["owner@example.com"] } },
    })
  })
  const run = async () => {
    const done = sendCheckReport("sub_1")
    await vi.advanceTimersByTimeAsync(2000)
    await done
  }

  it("is tried once more under the same name after a refusal", async () => {
    http.mockImplementationOnce(async () => reply(500)).mockImplementationOnce(async () => reply(200))
    await run()
    expect([nameSent(0), nameSent(1)]).toEqual(["check-report/sub_1", "check-report/sub_1"])
    expect(logger.error).not.toHaveBeenCalled()
  })

  it("says so where failures are read when both tries fail, and sends once when the first goes", async () => {
    http.mockImplementation(async () => reply(500))
    await run()
    expect(http).toHaveBeenCalledTimes(2)
    expect(logger.error).toHaveBeenCalledWith("[checks.report] not sent", expect.any(Error))
    http.mockReset()
    http.mockImplementation(async () => reply(200))
    await run()
    expect(http).toHaveBeenCalledTimes(1)
  })
})
