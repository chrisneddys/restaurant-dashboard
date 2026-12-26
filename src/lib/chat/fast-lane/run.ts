import { randomUUID } from "node:crypto"
import { z } from "zod"
import {
  Output,
  streamText,
  type LanguageModel,
  type ModelMessage,
  type UIMessageStreamWriter,
} from "ai"
import { RETURN_DEPARTMENTS } from "@/lib/chat/departments"
import { briefCheckList, checkBriefAnswer, BRIEF_TOOL } from "@/lib/chat/verify-numbers"
import type { FiledReturn } from "@/lib/chat/return"
import { BRIEF_PICTURE_IDS, type BriefPictureId, type BusinessBrief } from "@/lib/chat/brief/types"
import { linksFor } from "@/lib/chat/links-for"
import { FAST_LANE_INSTRUCTIONS } from "./prompt"

/**
 * THE FAST LANE — one streamed model call that answers from the brief.
 *
 * ## Why structured output, not tool calls
 *
 * The lane must decide BEFORE the reader sees anything whether the brief can
 * answer, and the cheapest place for that decision is the first field of a
 * strict JSON object: `lane` is "answer" or "needMore", generated in the
 * first handful of tokens. A tool call would leave the order of text and call
 * to the model. With the decision first, an escalation costs one time-to-
 * first-token and nothing has reached the screen.
 *
 * ## Same wire format as the tool loop
 *
 * The client already renders a turn from three kinds of part, and this lane
 * writes exactly those, so the UI needs no new format:
 *   - `tool-readBusinessBrief` — input/output available. Its output carries
 *     the brief's raw numbers (`facts`), which is what `verify-numbers`
 *     checks the answer against, and `present` when a picture was chosen,
 *     which `selectPresentations` draws (`fileReturn.show` names it).
 *   - `tool-fileReturn` — the verdict, figures and follow-ups, the same
 *     payload the `fileReturn` tool echoes.
 *   - text — the prose, streamed as it is generated.
 */

const figureSchema = z.object({
  value: z.string(),
  label: z.string(),
  delta: z.string().nullable(),
  direction: z.enum(["up", "down"]).nullable(),
})

/**
 * FIELD ORDER IS LATENCY. Structured output generates keys in schema order,
 * so this order is what the reader waits through:
 *   1. `lane` (+ `needMore`) — the decision, before anything is written;
 *   2. `department`, `verdict`, `figures`, `show`, `scope` — the head. The
 *      `fileReturn` part goes out the moment `prose` opens, so the big number
 *      and the verdict are on screen while the paragraph is still unwritten;
 *   3. `prose` — streamed as text deltas as it is generated;
 *   4. `followUps` — LAST, because nothing on screen waits for them: they
 *      are added to the same `fileReturn` part (same tool call id) when the
 *      object closes, under the paragraph where the chips are drawn.
 */
export const fastAnswerSchema = z.object({
  lane: z.enum(["answer", "needMore"]),
  needMore: z.string(),
  department: z.enum(RETURN_DEPARTMENTS),
  verdict: z.string(),
  figures: z.array(figureSchema),
  show: z.enum(["none", ...BRIEF_PICTURE_IDS]),
  scope: z.string(),
  prose: z.string(),
  followUps: z.array(z.string()),
})

export type FastAnswer = z.infer<typeof fastAnswerSchema>
type Partial = { [K in keyof FastAnswer]?: unknown }

export interface FastUsage {
  inputTokens: number
  outputTokens: number
  cachedTokens: number
  /**
   * True when the provider never reported usage (the call was stopped, timed
   * out or failed) and these are worked out from the prompt and the output
   * seen so far. Booked anyway: OpenAI bills a stopped call's input.
   */
  estimated?: boolean
}

export interface FastLaneResult {
  filed: Record<string, unknown>
  prose: string
  show: BriefPictureId | null
  usage: FastUsage
  finishReason: string | null
  /** From the call's start: first model token, first part written, end. */
  firstTokenMs: number | null
  firstPartMs: number | null
  totalMs: number
  /** Amounts the answer printed that match no number in the brief. */
  unchecked: string[]
  /** How the call ended: "stopped" by the reader, "error" mid-answer, or "ok". */
  outcome: "ok" | "stopped" | "error"
  /** The parts written, as `{ toolName, input, output }`, for persistence. */
  toolCalls: Array<{ toolName: string; input: unknown; output: unknown }>
  /**
   * True when the call broke before its verdict and figures were whole, so
   * NOTHING was written to the reader: the caller runs the tool loop instead
   * of settling on an empty answer.
   */
  nothingShown: boolean
}

export type FastLaneDecision =
  | {
      kind: "answer"
      decisionMs: number
      firstTokenMs: number | null
      emit: (writer: UIMessageStreamWriter) => Promise<FastLaneResult>
    }
  | {
      kind: "escalate"
      reason: string
      decisionMs: number
      firstTokenMs: number | null
      /**
       * The lane's own spend. A "needMore" call is let finish, so its usage is
       * the provider's; a timed-out or failed one is aborted, and its usage is
       * an estimate (`estimated: true`) — never nothing, since the input was billed.
       */
      usage: Promise<FastUsage>
    }

export interface FastLaneInput {
  model: LanguageModel
  brief: BusinessBrief
  /** Prior turns as plain text, oldest first. */
  history: ReadonlyArray<{ role: "user" | "assistant"; content: string }>
  /** The question as the reader sent it (scope sentence included). */
  question: string
  abortSignal?: AbortSignal
  /** The `prompt_cache_key`: same per account, so its brief prefix lands on a warm cache. */
  promptCacheKey?: string
  reasoningEffort?: "none" | "minimal" | "low" | "medium"
  /** Give up waiting for the lane's first decision after this long and escalate. */
  decisionTimeoutMs?: number
  maxOutputTokens?: number
}

const HISTORY_TURNS = 6
/**
 * The answer must start within 1-2 s and never take more than 5. The decision
 * is in the first handful of output tokens, so a lane that has not decided by
 * now is slow, and the tool loop still has time to answer inside the budget.
 */
export const DEFAULT_DECISION_TIMEOUT_MS = 1_500
const DEFAULT_MAX_OUTPUT_TOKENS = 450

/**
 * The lane's prompt: static instructions, then the brief, then the
 * conversation — in that order so OpenAI's prompt cache, which matches the
 * longest repeated PREFIX, re-reads the instructions and the brief from cache
 * on every question asked while the brief is unchanged.
 */
export function fastLanePrompt(input: Pick<FastLaneInput, "brief" | "history" | "question">): {
  system: string
  messages: ModelMessage[]
} {
  const history = input.history.slice(-HISTORY_TURNS).map(
    (m): ModelMessage => ({ role: m.role, content: m.content.slice(0, 2_000) }),
  )
  return {
    system: `${FAST_LANE_INSTRUCTIONS}\n\n${input.brief.text}`,
    messages: [...history, { role: "user", content: input.question }],
  }
}

/** About four characters a token: the same rough rule the mock model uses. */
function estimateUsage(promptChars: number, outputChars: number): FastUsage {
  return {
    inputTokens: Math.ceil(promptChars / 4),
    outputTokens: Math.ceil(outputChars / 4),
    // Counted as uncached: an estimate errs toward more spend, not less.
    cachedTokens: 0,
    estimated: true,
  }
}

function usageOf(u: unknown): FastUsage | null {
  if (!u || typeof u !== "object") return null
  const x = u as {
    inputTokens?: number
    outputTokens?: number
    inputTokenDetails?: { cacheReadTokens?: number }
    cachedInputTokens?: number
  }
  return {
    inputTokens: x.inputTokens ?? 0,
    outputTokens: x.outputTokens ?? 0,
    cachedTokens: x.inputTokenDetails?.cacheReadTokens ?? x.cachedInputTokens ?? 0,
  }
}

const clip = (s: unknown, n: number): string => (typeof s === "string" ? s.trim().slice(0, n) : "")

/** The model's fields as the `fileReturn` payload the client parses (`selectFiledReturn`). */
export function filedFromAnswer(a: Partial, showTool: string | null): Record<string, unknown> {
  const figures = (Array.isArray(a.figures) ? a.figures : [])
    .map((f) => (f && typeof f === "object" ? (f as Record<string, unknown>) : {}))
    .map((f) => ({
      value: clip(f.value, 24),
      label: clip(f.label, 28),
      ...(clip(f.delta, 16) ? { delta: clip(f.delta, 16) } : {}),
      ...(f.direction === "up" || f.direction === "down" ? { direction: f.direction } : {}),
    }))
    .filter((f) => f.value && f.label)
    .slice(0, 3)
  const followUps = (Array.isArray(a.followUps) ? a.followUps : [])
    .map((q) => clip(q, 90))
    .filter(Boolean)
    .slice(0, 3)
  const department = (RETURN_DEPARTMENTS as readonly string[]).includes(String(a.department))
    ? String(a.department)
    : "Sales"
  return {
    verdict: clip(a.verdict, 160) || "Here is what the brief shows.",
    department,
    ...(clip(a.scope, 80) ? { scope: clip(a.scope, 80) } : {}),
    figures: department === "No data" ? [] : figures,
    ...(followUps.length > 0 ? { followUps } : {}),
    ...(showTool ? { show: [showTool] } : {}),
  }
}

/**
 * The page behind every record the brief names, so a fast answer links the
 * same way a looked-up one does. Single records first: the cap falls on days.
 */
function briefLinks(brief: BusinessBrief) {
  const { invoices, inventory, priceMovers, topSellers, days } = brief.facts
  return linksFor({
    toolName: BRIEF_TOOL,
    args: null,
    result: [invoices, inventory, priceMovers, topSellers, days],
    stores: brief.facts.stores,
    today: brief.businessDay,
  })
}

function asFiledReturn(filed: Record<string, unknown>): FiledReturn {
  return {
    verdict: String(filed.verdict ?? ""),
    department: String(filed.department ?? ""),
    scope: String(filed.scope ?? ""),
    figures: (filed.figures as FiledReturn["figures"]) ?? [],
    followUps: (filed.followUps as string[]) ?? [],
    show: (filed.show as string[]) ?? [],
  }
}

/**
 * Start the lane and wait for its decision. Resolves within about one
 * time-to-first-token: "answer" hands back an `emit` that streams the rest
 * into the caller's writer; "escalate" means the caller runs the tool loop.
 */
export async function runFastLane(input: FastLaneInput): Promise<FastLaneDecision> {
  const t0 = performance.now()
  const since = () => Math.round(performance.now() - t0)
  const ctl = new AbortController()
  const onOuterAbort = () => ctl.abort()
  input.abortSignal?.addEventListener("abort", onOuterAbort, { once: true })

  let firstTokenMs: number | null = null
  let failure: unknown = null
  const prompt = fastLanePrompt(input)
  const promptChars = prompt.system.length + JSON.stringify(prompt.messages).length
  /** Raw output characters seen, for an estimate if the call never reports usage. */
  let outputChars = 0

  const result = streamText({
    model: input.model,
    ...prompt,
    output: Output.object({ schema: fastAnswerSchema, name: "answer" }),
    maxOutputTokens: input.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
    abortSignal: ctl.signal,
    maxRetries: 0,
    providerOptions: {
      openai: {
        reasoningEffort: input.reasoningEffort ?? "none",
        textVerbosity: "low",
        strictJsonSchema: true,
        ...(input.promptCacheKey ? { promptCacheKey: input.promptCacheKey } : {}),
      },
    },
    onChunk: ({ chunk }) => {
      if (chunk.type === "text-delta") {
        if (firstTokenMs === null) firstTokenMs = since()
        outputChars += chunk.text.length
      }
    },
    onError: ({ error }) => {
      failure = error
    },
  })

  const iterator = result.partialOutputStream[Symbol.asyncIterator]()
  let last: Partial = {}
  let done = false

  const next = async (): Promise<boolean> => {
    if (done) return false
    try {
      const r = await iterator.next()
      if (r.done) {
        done = true
        return false
      }
      last = (r.value ?? {}) as Partial
      return true
    } catch (err) {
      failure = failure ?? err
      done = true
      return false
    }
  }

  const finalUsage = async (): Promise<FastUsage | null> => {
    try {
      return usageOf(await result.totalUsage)
    } catch {
      return null
    }
  }
  /** The provider's usage, or an estimate when it never came (stopped, timed out, failed). */
  const usageOrEstimate = async (): Promise<FastUsage> => {
    const told = await finalUsage()
    // A stream that broke settles with zeros. No call reads zero tokens in.
    return told && told.inputTokens > 0 ? told : estimateUsage(promptChars, outputChars)
  }

  // ── The decision ──────────────────────────────────────────────────────
  let timer: ReturnType<typeof setTimeout> | undefined
  const timedOut = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), input.decisionTimeoutMs ?? DEFAULT_DECISION_TIMEOUT_MS)
  })
  const decide = (async (): Promise<"answer" | "needMore" | "failed"> => {
    while (await next()) {
      if (last.lane === "answer" || last.lane === "needMore") {
        // `needMore` has its reason right behind it; wait for the reason to
        // close (the next key opens) so the log names what was missing.
        if (last.lane === "needMore" && !("department" in last) && !done) continue
        return last.lane
      }
    }
    return "failed"
  })()
  const decision = await Promise.race([decide, timedOut])
  if (timer) clearTimeout(timer)

  if (decision !== "answer") {
    const reason =
      decision === "needMore"
        ? `needMore: ${clip(last.needMore, 120) || "not in brief"}`
        : decision === "timeout"
          ? "timeout"
          : `failed: ${String((failure as Error | null)?.message ?? failure ?? "no output").slice(0, 160)}`
    if (decision === "needMore") {
      // Let the short remainder finish so the call's usage is known and billed.
      void Promise.resolve(result.consumeStream({ onError: () => undefined })).catch(() => undefined)
    } else {
      ctl.abort()
    }
    input.abortSignal?.removeEventListener("abort", onOuterAbort)
    return {
      kind: "escalate",
      reason,
      decisionMs: since(),
      firstTokenMs,
      // Aborted above, so the provider reports nothing: book the estimate.
      usage: decision === "needMore" ? usageOrEstimate() : Promise.resolve(estimateUsage(promptChars, outputChars)),
    }
  }

  // ── The answer ────────────────────────────────────────────────────────
  const emit = async (writer: UIMessageStreamWriter): Promise<FastLaneResult> => {
    let firstPartMs: number | null = null
    let filed: Record<string, unknown> | null = null
    let fileId: string | null = null
    let showTool: string | null = null
    let show: BriefPictureId | null = null
    let textId: string | null = null
    let shown = ""
    const toolCalls: FastLaneResult["toolCalls"] = []

    /*
     * The head is complete once the model has moved past it: `prose` (or,
     * for an answer with no paragraph, `followUps`) has opened, so verdict,
     * figures, show and scope are closed values, not partial ones.
     */
    const headDone = () => "prose" in last || "followUps" in last

    const writeHead = () => {
      const pick = last.show
      show =
        typeof pick === "string" && pick !== "none" && (BRIEF_PICTURE_IDS as readonly string[]).includes(pick)
          ? (pick as BriefPictureId)
          : null
      const picture = show ? (input.brief.pictures[show] ?? null) : null
      if (!picture) show = null
      showTool = picture ? BRIEF_TOOL : null
      const briefInput = { asOf: input.brief.asOf }
      const briefOutput = {
        asOf: input.brief.asOf,
        facts: input.brief.facts,
        // What the client and a reopened thread check the answer against:
        // the same list `checkBriefAnswer` uses here (see verify-numbers).
        check: briefCheckList(input.brief),
        ...(picture ? { present: picture } : {}),
        links: briefLinks(input.brief),
      }
      filed = filedFromAnswer(last, showTool)
      const briefId = randomUUID()
      writer.write({ type: "tool-input-available", toolCallId: briefId, toolName: BRIEF_TOOL, input: briefInput })
      writer.write({ type: "tool-output-available", toolCallId: briefId, output: briefOutput })
      fileId = randomUUID()
      writer.write({ type: "tool-input-available", toolCallId: fileId, toolName: "fileReturn", input: filed })
      writer.write({ type: "tool-output-available", toolCallId: fileId, output: filed })
      toolCalls.push({ toolName: BRIEF_TOOL, input: briefInput, output: briefOutput })
      firstPartMs = since()
    }

    const writeProse = (prose: string) => {
      if (!prose.startsWith(shown) || prose.length === shown.length) return
      const delta = prose.slice(shown.length)
      if (textId === null) {
        textId = randomUUID()
        writer.write({ type: "text-start", id: textId })
      }
      writer.write({ type: "text-delta", id: textId, delta })
      shown = prose
    }

    // The head (verdict, figures, picture) goes out the moment the model
    // opens `prose`; the prose then streams as it grows.
    if (headDone()) writeHead()
    while (await next()) {
      if (!filed && headDone()) writeHead()
      if (filed && typeof last.prose === "string") writeProse(last.prose)
    }
    // The final object, when it parsed, is the authority; the partial otherwise.
    try {
      const final = (await result.output) as FastAnswer | undefined
      if (final) last = final as unknown as Partial
    } catch {
      /* truncated or invalid — keep the last partial */
    }
    // Broken before the head was whole: write nothing, so the caller can still
    // answer from the tool loop. A half-written verdict is not a figure.
    const nothingShown = !filed && !headDone() && !input.abortSignal?.aborted
    if (nothingShown) {
      const usage = await usageOrEstimate()
      input.abortSignal?.removeEventListener("abort", onOuterAbort)
      return {
        filed: {},
        prose: "",
        show: null,
        usage,
        finishReason: failure ? "error" : "length",
        firstTokenMs,
        firstPartMs: null,
        totalMs: since(),
        unchecked: [],
        outcome: "error",
        toolCalls: [],
        nothingShown,
      }
    }
    if (!filed) writeHead()
    if (typeof last.prose === "string") writeProse(last.prose)
    if (textId !== null) writer.write({ type: "text-end", id: textId })

    /*
     * The follow-ups (and the final scope) arrive after the prose. They are
     * written onto the SAME `fileReturn` part — a second output for the same
     * tool call id replaces the first on the client — so the reader never
     * sees two returns, and nothing above the paragraph changes: the head
     * fields are the ones already written, kept as they were.
     */
    const head = filed as Record<string, unknown> | null
    const complete = filedFromAnswer(last, showTool)
    const finalFiled: Record<string, unknown> = head
      ? {
          ...head,
          ...(complete.scope ? { scope: complete.scope } : {}),
          ...(complete.followUps ? { followUps: complete.followUps } : {}),
        }
      : complete
    if (fileId && JSON.stringify(finalFiled) !== JSON.stringify(head)) {
      writer.write({ type: "tool-output-available", toolCallId: fileId, output: finalFiled })
    }
    filed = finalFiled
    toolCalls.push({ toolName: "fileReturn", input: finalFiled, output: finalFiled })

    const usage = await usageOrEstimate()
    const outcome: FastLaneResult["outcome"] = input.abortSignal?.aborted ? "stopped" : failure ? "error" : "ok"
    let finishReason: string | null = null
    try {
      finishReason = (await result.finishReason) ?? null
    } catch {
      finishReason = failure ? "error" : null
    }
    input.abortSignal?.removeEventListener("abort", onOuterAbort)
    const filedNow = filed as Record<string, unknown> | null
    const check = checkBriefAnswer(input.brief, filedNow ? asFiledReturn(filedNow) : null, shown)
    return {
      filed: filedNow ?? {},
      prose: shown.trim(),
      show,
      usage,
      finishReason,
      firstTokenMs,
      firstPartMs,
      totalMs: since(),
      unchecked: check.unchecked,
      outcome,
      toolCalls,
      nothingShown: false,
    }
  }

  return { kind: "answer", decisionMs: since(), firstTokenMs, emit }
}
