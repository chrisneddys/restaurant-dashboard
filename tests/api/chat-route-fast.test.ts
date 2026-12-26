/*
 * The fast lane in the route: an answer from the brief goes out as the same
 * parts a tool-loop answer uses and is recorded as lane=fast; a "needMore"
 * hands the SAME response to the tool loop, and both calls are billed.
 */
import { describe, it, expect, vi, beforeEach } from "vitest"
import { MockLanguageModelV3 } from "ai/test"
import { mockFastModel } from "@/lib/chat/fast-lane/mock-model"
import type { FastAnswer } from "@/lib/chat/fast-lane/run"
import { briefFixture } from "../lib/chat/fixtures/business-brief"

const models: unknown[] = []
const modelIds: string[] = []
vi.mock("@ai-sdk/openai", () => ({
  openai: (id: string) => {
    modelIds.push(id)
    return models.shift()
  },
}))
vi.mock("next-auth", () => ({ getServerSession: vi.fn() }))
vi.mock("@/lib/auth", () => ({ authOptions: {}, hasOwnerAccess: () => true }))
vi.mock("@/lib/rate-limit", () => ({ rateLimit: vi.fn(async () => null), RATE_LIMIT_TIERS: { moderate: {} } }))
const chatTurnCreate = vi.fn(async (_a: unknown) => ({}))
const aiUsageCreate = vi.fn(async (_a: unknown) => ({ id: "ev1" }))
vi.mock("@/lib/prisma", () => ({
  prisma: { chatTurn: { create: (a: unknown) => chatTurnCreate(a) }, aiUsageEvent: { create: (a: unknown) => aiUsageCreate(a) } },
}))
vi.mock("@/lib/chat/prisma-chat", () => ({
  chatPrisma: { conversation: { findUnique: vi.fn(async () => ({ title: null })) } },
}))
vi.mock("@/lib/chat/tools", () => ({ chatTools: {} }))
vi.mock("@/lib/chat/tool-groups", () => ({ activeToolsForPage: () => [], toolsInGroups: () => [], groupsNamedIn: () => [] }))
vi.mock("@/lib/chat/tool-group-classifier", () => ({ classifyToolGroups: vi.fn(async () => null) }))
vi.mock("@/lib/chat/data-as-of", () => ({
  asOfForTool: vi.fn(async () => null),
  maxAsOfForTools: vi.fn(async () => null),
  everyToolStamped: () => true,
}))
const getBusinessBrief = vi.fn()
vi.mock("@/lib/chat/brief", () => ({ getBusinessBrief: (...a: unknown[]) => getBusinessBrief(...a) }))
vi.mock("@/lib/chat/answer-cache", () => ({
  answerCacheKey: () => "k",
  readCachedAnswer: vi.fn(async () => null),
  writeCachedAnswer: vi.fn(),
}))
vi.mock("@/lib/chat/conversation", () => ({
  appendMessage: vi.fn(async () => ({ id: "m" })),
  assertConversationAccess: vi.fn(),
  createConversation: vi.fn(async () => ({ id: "conv-1" })),
  getRecentHistory: vi.fn(async () => []),
  setConversationTitle: vi.fn(),
}))
vi.mock("@/lib/chat/system-prompt", () => ({ buildSystemPrompt: vi.fn(async () => "sys") }))
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }))
vi.mock("@/lib/chat/auto-title", () => ({ generateConversationTitle: vi.fn(async () => null) }))
vi.mock("@/lib/chat/spend-cap", () => ({
  checkDailyBudget: vi.fn(async () => ({ overBudget: false, spentUsd: 0, budgetUsd: 5 })),
}))

import { getServerSession } from "next-auth"
import { POST } from "@/app/api/chat/route"
import { appendMessage, getRecentHistory, setConversationTitle } from "@/lib/chat/conversation"

function req(text: string, effort?: "quick" | "careful", extra: { signal?: AbortSignal; conversationId?: string } = {}) {
  return new Request("http://x/api/chat", {
    method: "POST",
    signal: extra.signal,
    body: JSON.stringify({
      messages: [{ id: "1", role: "user", parts: [{ type: "text", text }] }],
      askScope: { pageId: "sales", ...(effort ? { effort } : {}) },
      ...(extra.conversationId ? { conversationId: extra.conversationId } : {}),
    }),
  })
}

const settle = () => new Promise((r) => setTimeout(r, 40))

const ANSWER: FastAnswer = {
  lane: "answer",
  needMore: "",
  department: "Sales",
  verdict: "Yesterday's net sales were $8,210.",
  figures: [{ value: "$8,210", label: "Net sales", delta: "+3.9%", direction: "up" }],
  scope: "All stores · Yesterday",
  show: "none",
  followUps: [],
  prose: "Up $310 on the same Tuesday last week.",
}

function toolLoopModel(text: string) {
  return new MockLanguageModelV3({
    doStream: async () => ({
      stream: new ReadableStream({
        start(c) {
          for (const p of [
            { type: "stream-start", warnings: [] },
            { type: "text-start", id: "t" },
            { type: "text-delta", id: "t", delta: text },
            { type: "text-end", id: "t" },
            {
              type: "finish",
              finishReason: { unified: "stop", raw: "stop" },
              usage: {
                inputTokens: { total: 9000, noCache: 9000, cacheRead: 0, cacheWrite: 0 },
                outputTokens: { total: 50, text: 50, reasoning: 0 },
              },
            },
          ])
            c.enqueue(p as never)
          c.close()
        },
      }),
    }),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  models.length = 0
  modelIds.length = 0
  vi.mocked(getServerSession).mockResolvedValue({ user: { id: "u1", accountId: "acct-A", role: "OWNER" } } as never)
  getBusinessBrief.mockResolvedValue({ brief: briefFixture(), state: "fresh", waitedMs: 0 })
})

describe("POST /api/chat — fast lane", () => {
  it("answers from the brief in one call, with the parts the client already parses", async () => {
    models.push(mockFastModel(ANSWER))
    const res = await POST(req("How was yesterday?"))
    const body = await res.text()
    await settle()

    expect(res.headers.get("x-chat-turn-id")).toBeTruthy()
    expect(body).toContain('"toolName":"readBusinessBrief"')
    expect(body).toContain('"toolName":"fileReturn"')
    // The prose streams as deltas; joined, they are the model's paragraph.
    const prose = [...body.matchAll(/"type":"text-delta","id":"[^"]+","delta":"((?:[^"\\]|\\.)*)"/g)]
      .map((m) => JSON.parse(`"${m[1]}"`) as string)
      .join("")
    expect(prose).toBe(ANSWER.prose)
    expect(body).toContain('"lane":"fast"')
    expect(modelIds).toHaveLength(1)
    // The brief was asked for this account only.
    expect(getBusinessBrief.mock.calls[0][0]).toBe("acct-A")

    const turn = (chatTurnCreate.mock.calls[0] as unknown as [{ data: Record<string, unknown> }])[0].data
    expect(String(turn.finishReason)).toMatch(/^stop;lane=fast;ttft=\d+;first=\d+;total=\d+$/)
    expect(turn.status).toBe("OK")
    expect(turn.toolsUsed).toEqual(["readBusinessBrief", "fileReturn"])
    const usage = (aiUsageCreate.mock.calls[0] as unknown as [{ data: Record<string, unknown> }])[0].data
    expect(usage.feature).toBe("chat-fast")
    const assistant = vi.mocked(appendMessage).mock.calls.find((c) => c[1].role === "assistant")!
    expect(assistant[1].toolCalls?.map((t) => t.toolName)).toEqual(["readBusinessBrief", "fileReturn"])
    expect(setConversationTitle).toHaveBeenCalledWith(expect.anything(), "conv-1", "Yesterday's net sales were $8,210")
  })

  it("hands a question the brief cannot answer to the tool loop in the same response", async () => {
    models.push(
      mockFastModel({ ...ANSWER, lane: "needMore", needMore: "Sysco invoices", verdict: "", figures: [], prose: "" }),
      toolLoopModel("Sysco billed $812.50 on its last invoice."),
    )
    const res = await POST(req("What did Sysco bill us last?"))
    const body = await res.text()
    await settle()

    expect(body).toContain("Sysco billed $812.50")
    expect(body).not.toContain('"toolName":"readBusinessBrief"')
    expect(body).toContain('"lane":"escalated"')
    expect(modelIds).toHaveLength(2)
    const turn = (chatTurnCreate.mock.calls[0] as unknown as [{ data: Record<string, unknown> }])[0].data
    expect(String(turn.finishReason)).toContain("lane=escalated")
    expect(String(turn.finishReason)).toContain("why=needMore:_Sysco_invoices")
    // Both calls are billed: the fast attempt and the tool loop.
    const features = aiUsageCreate.mock.calls.map((c) => (c[0] as { data: { feature: string } }).data.feature).sort()
    expect(features).toEqual(["chat", "chat-fast"])
    // ...and both count toward the account's daily cap (it sums by user).
    for (const c of aiUsageCreate.mock.calls) expect((c[0] as { data: { userId: string } }).data.userId).toBe("u1")
  })

  it("Careful skips the lane and does not wait for the brief", async () => {
    models.push(toolLoopModel("A careful answer."))
    const res = await POST(req("How was yesterday?", "careful"))
    const body = await res.text()
    await settle()
    expect(body).toContain("A careful answer.")
    expect(getBusinessBrief).not.toHaveBeenCalled()
    const turn = (chatTurnCreate.mock.calls[0] as unknown as [{ data: Record<string, unknown> }])[0].data
    expect(String(turn.finishReason)).toContain("lane=tools")
  })

  it("no brief in time means the tool loop, not a wait", async () => {
    getBusinessBrief.mockRejectedValue(new Error("db down"))
    models.push(toolLoopModel("From the tools."))
    const res = await POST(req("How was yesterday?"))
    expect(await res.text()).toContain("From the tools.")
    expect(modelIds).toHaveLength(1)
  })

  it("stores the answer as the reader saw it: verdict, figures and paragraph", async () => {
    models.push(mockFastModel(ANSWER))
    await (await POST(req("How was yesterday?"))).text()
    await settle()
    const turn = (chatTurnCreate.mock.calls[0] as unknown as [{ data: Record<string, unknown> }])[0].data
    expect(turn.assistantMessage).toBe(
      "Yesterday's net sales were $8,210.\nNet sales: $8,210 (+3.9%)\nUp $310 on the same Tuesday last week.",
    )
    // The thread's row keeps the paragraph; the head is drawn from its filed
    // return and replayed with it by `getRecentHistory`.
    const assistant = vi.mocked(appendMessage).mock.calls.find((c) => c[1].role === "assistant")!
    expect(assistant[1].content).toBe(ANSWER.prose)
  })

  it("an answer with no paragraph is stored as its verdict and figures, never empty", async () => {
    models.push(mockFastModel({ ...ANSWER, prose: "" }))
    await (await POST(req("How was yesterday?"))).text()
    await settle()
    const assistant = vi.mocked(appendMessage).mock.calls.find((c) => c[1].role === "assistant")!
    expect(assistant[1].content).toBe("Yesterday's net sales were $8,210.\nNet sales: $8,210 (+3.9%)")
  })

  it("a fast answer the reader stops is recorded as STOPPED and its spend is booked as an estimate", async () => {
    const ctl = new AbortController()
    models.push(mockFastModel(ANSWER, { chunkDelayMs: 15, chunkSize: 8 }))
    const res = await POST(req("How was yesterday?", undefined, { signal: ctl.signal }))
    setTimeout(() => ctl.abort(), 150)
    await res.text().catch(() => "")
    await new Promise((r) => setTimeout(r, 200))
    const turn = (chatTurnCreate.mock.calls[0] as unknown as [{ data: Record<string, unknown> }])[0].data
    expect(turn.status).toBe("STOPPED")
    expect(String(turn.finishReason)).toMatch(/^aborted;lane=fast/)
    const usage = (aiUsageCreate.mock.calls[0] as unknown as [{ data: Record<string, unknown> }])[0].data
    expect(usage.feature).toBe("chat-fast-estimated")
    expect(Number(usage.inputTokens)).toBeGreaterThan(0)
  })

  /** A fast call whose stream sends the first part of the answer, then fails. */
  function brokenFastModel(until: string) {
    const whole = JSON.stringify(ANSWER)
    const text = whole.slice(0, whole.indexOf(until) + until.length)
    return new MockLanguageModelV3({
      doStream: async () => ({
        stream: new ReadableStream({
          start(c) {
            for (const p of [
              { type: "stream-start", warnings: [] },
              { type: "text-start", id: "t" },
              ...(text.match(/[\s\S]{1,8}/g) ?? []).map((delta) => ({ type: "text-delta", id: "t", delta })),
              { type: "error", error: new Error("socket hang up") },
            ])
              c.enqueue(p as never)
            c.close()
          },
        }),
      }),
    })
  }

  it("an answer that breaks in its paragraph is stored with the unfinished note", async () => {
    models.push(brokenFastModel("Up $310 on"))
    const body = await (await POST(req("How was yesterday?"))).text()
    await settle()
    expect(body).toContain('"cut":true')
    const assistant = vi.mocked(appendMessage).mock.calls.find((c) => c[1].role === "assistant")!
    expect(assistant[1].content).toMatch(/^Up \$310[\s\S]*\[This answer failed before it finished\.\]$/)
  })

  it("an answer that breaks before its figures goes to the tool loop, and the reader never sees the stump", async () => {
    models.push(brokenFastModel("net sales were $8"), toolLoopModel("From the tools."))
    const body = await (await POST(req("How was yesterday?"))).text()
    await settle()
    expect(body).toContain("From the tools.")
    expect(body).not.toContain("Here is what the brief shows")
    expect(modelIds).toHaveLength(2)
    expect(aiUsageCreate.mock.calls).toHaveLength(2)
  })

  it("waits about 300 ms for a brief that is not cached, then answers from the tool loop", async () => {
    getBusinessBrief.mockImplementation(
      () => new Promise((r) => setTimeout(() => r({ brief: briefFixture(), state: "built", waitedMs: 3000 }), 3000)),
    )
    models.push(toolLoopModel("From the tools."))
    const started = performance.now()
    const res = await POST(req("How was yesterday?"))
    expect(await res.text()).toContain("From the tools.")
    expect(performance.now() - started).toBeLessThan(1_200)
    expect(modelIds).toHaveLength(1)
  })

  it("asks for the brief without waiting for the thread's history to load", async () => {
    let historyDone = false
    vi.mocked(getRecentHistory).mockImplementationOnce(
      () =>
        new Promise((r) =>
          setTimeout(() => {
            historyDone = true
            r([])
          }, 80),
        ),
    )
    let askedBeforeHistory: boolean | null = null
    getBusinessBrief.mockImplementation(async () => {
      askedBeforeHistory ??= !historyDone
      return { brief: briefFixture(), state: "fresh", waitedMs: 0 }
    })
    models.push(mockFastModel(ANSWER))
    await (await POST(req("How was yesterday?", undefined, { conversationId: "conv-9" }))).text()
    expect(askedBeforeHistory).toBe(true)
  })
})
