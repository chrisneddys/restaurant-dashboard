import { describe, it, expect } from "vitest"
import { createUIMessageStream, readUIMessageStream, type UIMessage } from "ai"
import { MockLanguageModelV3 } from "ai/test"
import { runFastLane, fastLanePrompt, filedFromAnswer, DEFAULT_DECISION_TIMEOUT_MS, type FastAnswer } from "@/lib/chat/fast-lane/run"
import { mockFastModel } from "@/lib/chat/fast-lane/mock-model"
import { FAST_LANE_INSTRUCTIONS } from "@/lib/chat/fast-lane/prompt"
import { selectFiledReturn, selectPresentations, type ReturnPart } from "@/lib/chat/return"
import { checkAnswerNumbers } from "@/lib/chat/verify-numbers"
import { briefFixture } from "./fixtures/business-brief"

const ANSWER: FastAnswer = {
  lane: "answer",
  needMore: "",
  department: "Sales",
  verdict: "Yesterday's net sales were $8,210, up on the same day last week.",
  figures: [
    { value: "$8,210", label: "Net sales", delta: "+3.9%", direction: "up" },
    { value: "24.1%", label: "Labor", delta: null, direction: null },
  ],
  scope: "All stores · Yesterday (Tue Dec 16)",
  show: "weeksSales",
  followUps: ["How did food cost do yesterday?"],
  prose: "That is $310 more than the same Tuesday last week. Labor held at 24.1%.",
}

const NEED_MORE: FastAnswer = {
  lane: "needMore",
  needMore: "a specific vendor's invoices",
  department: "No data",
  verdict: "",
  figures: [],
  scope: "",
  show: "none",
  followUps: [],
  prose: "",
}

async function collect(run: (writer: Parameters<Parameters<typeof createUIMessageStream>[0]["execute"]>[0]["writer"]) => Promise<void>) {
  const stream = createUIMessageStream({ execute: async ({ writer }) => run(writer) })
  let last: UIMessage | undefined
  for await (const m of readUIMessageStream({ stream })) last = m
  return last!
}

describe("fast lane", () => {
  it("puts the static instructions first, then the brief, then the conversation (prompt-cache order)", () => {
    const brief = briefFixture()
    const { system, messages } = fastLanePrompt({ brief, history: [{ role: "user", content: "hi" }, { role: "assistant", content: "hello" }], question: "sales?" })
    expect(system.startsWith(FAST_LANE_INSTRUCTIONS)).toBe(true)
    expect(system.endsWith(brief.text)).toBe(true)
    expect(messages.at(-1)).toEqual({ role: "user", content: "sales?" })
    expect(messages).toHaveLength(3)
  })

  it("answers: writes the brief part, a fileReturn the client parses, the picture and the prose", async () => {
    const brief = briefFixture()
    const decision = await runFastLane({ model: mockFastModel(ANSWER), brief, history: [], question: "how was yesterday?" })
    expect(decision.kind).toBe("answer")
    if (decision.kind !== "answer") return
    let result: Awaited<ReturnType<typeof decision.emit>> | null = null
    const message = await collect(async (writer) => {
      result = await decision.emit(writer)
    })
    const parts = message.parts as unknown as ReturnPart[]
    const filed = selectFiledReturn(parts)
    expect(filed?.verdict).toBe(ANSWER.verdict)
    expect(filed?.figures.map((f) => f.value)).toEqual(["$8,210", "24.1%"])
    expect(filed?.show).toEqual(["readBusinessBrief"])
    // The picture is the one built with the brief, drawn through the existing selector.
    const shown = selectPresentations(parts, filed!.show)
    expect(shown).toHaveLength(1)
    expect(shown[0].present.title).toBe("Net sales by week")
    const text = parts.filter((p) => p.type === "text").map((p) => p.text).join("")
    expect(text).toBe(ANSWER.prose)
    // Every amount is in the brief: the client-side check passes untouched.
    expect(checkAnswerNumbers(parts, filed, text).unchecked).toEqual([])
    expect(result!.unchecked).toEqual([])
    expect(result!.usage?.outputTokens).toBeGreaterThan(0)
    expect(result!.firstPartMs).not.toBeNull()
  })

  it("writes the verdict and figures BEFORE the prose, streams the prose in deltas, and adds follow-ups to the same return", async () => {
    const brief = briefFixture()
    const decision = await runFastLane({
      model: mockFastModel(ANSWER, { chunkSize: 6 }),
      brief,
      history: [],
      question: "how was yesterday?",
    })
    if (decision.kind !== "answer") throw new Error("expected answer")
    const chunks: Array<Record<string, unknown>> = []
    const writer = {
      write: (c: unknown) => void chunks.push(c as Record<string, unknown>),
      merge: () => undefined,
      onError: undefined,
    } as unknown as Parameters<typeof decision.emit>[0]
    await decision.emit(writer)

    const types = chunks.map((c) => c.type)
    const fileIn = chunks.findIndex((c) => c.type === "tool-input-available" && c.toolName === "fileReturn")
    const firstText = types.indexOf("text-delta")
    expect(fileIn).toBeGreaterThanOrEqual(0)
    expect(firstText).toBeGreaterThan(fileIn)
    // The head carries the verdict and figures, and no follow-ups yet.
    const head = chunks[fileIn].input as Record<string, unknown>
    expect(head.verdict).toBe(ANSWER.verdict)
    expect((head.figures as unknown[]).length).toBe(2)
    expect(head.followUps).toBeUndefined()
    // Prose arrives as several deltas, not one block at the end.
    expect(types.filter((t) => t === "text-delta").length).toBeGreaterThan(1)
    // Follow-ups land on the SAME tool call, after the prose.
    const outs = chunks.filter((c) => c.type === "tool-output-available" && c.toolCallId === chunks[fileIn].toolCallId)
    expect(outs).toHaveLength(2)
    expect((outs[1].output as Record<string, unknown>).followUps).toEqual(ANSWER.followUps)
    expect(chunks.lastIndexOf(outs[1])).toBeGreaterThan(types.lastIndexOf("text-delta"))
  })

  it("flags an amount the brief does not hold", async () => {
    const brief = briefFixture()
    const made = { ...ANSWER, prose: "Sales should reach $9,999 by Sunday." }
    const decision = await runFastLane({ model: mockFastModel(made), brief, history: [], question: "q" })
    if (decision.kind !== "answer") throw new Error("expected answer")
    let unchecked: string[] = []
    await collect(async (writer) => {
      unchecked = (await decision.emit(writer)).unchecked
    })
    expect(unchecked).toEqual(["$9,999"])
  })

  it("escalates on needMore, with the reason, before anything is written", async () => {
    const decision = await runFastLane({ model: mockFastModel(NEED_MORE), brief: briefFixture(), history: [], question: "what did Sysco bill us?" })
    expect(decision.kind).toBe("escalate")
    if (decision.kind !== "escalate") return
    expect(decision.reason).toContain("vendor")
    // The short remainder is billed and its usage recorded.
    expect((await decision.usage)?.inputTokens).toBeGreaterThan(0)
  })

  it("escalates when the model errors", async () => {
    const model = new MockLanguageModelV3({
      doStream: async () => {
        throw new Error("The model `gpt-x` does not exist")
      },
    })
    const decision = await runFastLane({ model, brief: briefFixture(), history: [], question: "q" })
    expect(decision.kind).toBe("escalate")
    if (decision.kind === "escalate") expect(decision.reason).toMatch(/^failed/)
  })

  it("escalates when no decision arrives in time", async () => {
    const decision = await runFastLane({
      model: mockFastModel(ANSWER, { firstTokenDelayMs: 300 }),
      brief: briefFixture(),
      history: [],
      question: "q",
      decisionTimeoutMs: 50,
    })
    expect(decision).toMatchObject({ kind: "escalate", reason: "timeout" })
    // Aborted, so the provider reports nothing — the input it billed is booked
    // as an estimate from the prompt's size, never as $0.
    if (decision.kind !== "escalate") return
    const usage = await decision.usage
    const { system } = fastLanePrompt({ brief: briefFixture(), history: [], question: "q" })
    expect(usage.estimated).toBe(true)
    expect(usage.inputTokens).toBeGreaterThanOrEqual(Math.floor(system.length / 4))
  })

  it("books an errored call's input as an estimate too", async () => {
    const model = new MockLanguageModelV3({
      doStream: async () => {
        throw new Error("upstream 500")
      },
    })
    const decision = await runFastLane({ model, brief: briefFixture(), history: [], question: "q" })
    if (decision.kind !== "escalate") throw new Error("expected escalate")
    expect(await decision.usage).toMatchObject({ estimated: true })
    expect((await decision.usage).inputTokens).toBeGreaterThan(0)
  })

  it("decides within 1.5 s by default, so an escalated answer still starts inside the 5 s budget", () => {
    expect(DEFAULT_DECISION_TIMEOUT_MS).toBe(1_500)
  })

  it("an answer the reader stops is reported as stopped, with its usage estimated", async () => {
    const ctl = new AbortController()
    const decision = await runFastLane({
      model: mockFastModel(ANSWER, { chunkDelayMs: 15, chunkSize: 8 }),
      brief: briefFixture(),
      history: [],
      question: "q",
      abortSignal: ctl.signal,
    })
    if (decision.kind !== "answer") throw new Error("expected answer")
    let result: Awaited<ReturnType<typeof decision.emit>> | null = null
    await collect(async (writer) => {
      setTimeout(() => ctl.abort(), 120)
      result = await decision.emit(writer)
    })
    expect(result!.outcome).toBe("stopped")
    expect(result!.usage.estimated).toBe(true)
    expect(result!.usage.inputTokens).toBeGreaterThan(0)
  })

  /** A model whose stream sends `text`, then fails. */
  const breaksAfter = (text: string) =>
    new MockLanguageModelV3({
      doStream: async () => ({
        stream: new ReadableStream({
          start(c) {
            c.enqueue({ type: "stream-start", warnings: [] } as never)
            c.enqueue({ type: "text-start", id: "t" } as never)
            for (let i = 0; i < text.length; i += 8) c.enqueue({ type: "text-delta", id: "t", delta: text.slice(i, i + 8) } as never)
            c.enqueue({ type: "error", error: new Error("socket hang up") } as never)
            c.close()
          },
        }),
      }),
    })

  it("writes nothing when the call breaks before its verdict and figures are whole", async () => {
    const decision = await runFastLane({
      model: breaksAfter('{"lane":"answer","needMore":"","department":"Sales","verdict":"Hollywood led with $4,'),
      brief: briefFixture(),
      history: [],
      question: "q",
    })
    if (decision.kind !== "answer") throw new Error("expected answer")
    const wrote: unknown[] = []
    const r = await decision.emit({ write: (c: unknown) => void wrote.push(c), merge: () => undefined, onError: undefined } as never)
    expect(r.nothingShown).toBe(true)
    expect(wrote).toEqual([])
    expect(r.usage.inputTokens).toBeGreaterThan(0)
  })

  it("reports an answer that breaks in the middle of its paragraph as an error", async () => {
    const whole = JSON.stringify(ANSWER)
    const decision = await runFastLane({
      model: breaksAfter(whole.slice(0, whole.indexOf('"prose"') + 40)),
      brief: briefFixture(),
      history: [],
      question: "q",
    })
    if (decision.kind !== "answer") throw new Error("expected answer")
    const r = await decision.emit({ write: () => undefined, merge: () => undefined, onError: undefined } as never)
    expect(r).toMatchObject({ nothingShown: false, outcome: "error" })
    expect(r.filed.verdict).toBe(ANSWER.verdict)
  })

  it("shapes a fileReturn within the client's limits", () => {
    const filed = filedFromAnswer(
      {
        verdict: "x".repeat(300),
        department: "Nope",
        figures: [1, 2, 3, 4].map((i) => ({ value: `$${i}`, label: "l".repeat(40), delta: "", direction: "sideways" })),
        followUps: ["a", "", "b", "c", "d"],
      },
      null,
    )
    expect((filed.verdict as string).length).toBe(160)
    expect(filed.department).toBe("Sales")
    expect(filed.figures).toHaveLength(3)
    expect((filed.figures as Array<{ label: string; delta?: string; direction?: string }>)[0]).toEqual({ value: "$1", label: "l".repeat(28) })
    expect(filed.followUps).toEqual(["a", "b", "c"])
    expect(filed.show).toBeUndefined()
  })
})
