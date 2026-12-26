import { createHash, randomUUID } from "node:crypto"
import { NextResponse, after } from "next/server"
import { getServerSession } from "next-auth"
import {
  convertToModelMessages,
  stepCountIs,
  streamText,
  createUIMessageStream,
  createUIMessageStreamResponse,
  tool,
  type JSONValue,
  type ModelMessage,
  type ToolSet,
  type UIMessage,
  type UIMessageChunk,
} from "ai"
import { openai } from "@ai-sdk/openai"
import { Prisma } from "@/generated/prisma/client"
import { authOptions, hasOwnerAccess } from "@/lib/auth"
import { getAccountStores } from "@/lib/account-stores"
import { rateLimit, RATE_LIMIT_TIERS } from "@/lib/rate-limit"
import { prisma } from "@/lib/prisma"
import { computeCostUsd, recordAiUsage } from "@/lib/monitoring/ai-usage"
import { chatPrisma } from "@/lib/chat/prisma-chat"
import { chatTools, type ChatToolContext } from "@/lib/chat/tools"
import { NAV_TOOL_GROUPS, activeToolsForPage, groupsNamedIn, toolsInGroups } from "@/lib/chat/tool-groups"
import { classifyToolGroups } from "@/lib/chat/tool-group-classifier"
import { asOfForTool, maxAsOfForTools, everyToolStamped } from "@/lib/chat/data-as-of"
import { linksFor, type AnswerLink } from "@/lib/chat/links-for"
import { presentFor, type Presentation } from "@/lib/chat/present"
import {
  answerCacheKey,
  readCachedAnswer,
  writeCachedAnswer,
} from "@/lib/chat/answer-cache"
import type { AskRequestScope } from "@/lib/counter/ask-context"
import { businessDay } from "@/lib/counter/business-date"
import { openFailures, SLOW_SENTENCE } from "@/lib/counter/ask-meta"
import {
  appendMessage,
  assertConversationAccess,
  createConversation,
  getRecentHistory,
  setConversationTitle,
} from "@/lib/chat/conversation"
import { buildSystemPrompt } from "@/lib/chat/system-prompt"
import {
  CHAT_FAST_MODEL,
  CHAT_FAST_REASONING_EFFORT,
  CHAT_REASONING_EFFORT,
  CHAT_ROUTING_MODEL,
  CHAT_WRITE_REASONING_EFFORT,
  fastLaneEnabled,
} from "@/lib/chat/openai-client"
import { getBusinessBrief, type BusinessBrief } from "@/lib/chat/brief"
import { describeOpenRecord, openRecordRef, pointsAtRecord, recordKey, RECORD_GROUPS } from "@/lib/chat/open-record"
import { runFastLane, type FastUsage } from "@/lib/chat/fast-lane/run"
import { encodeTurnTiming, type ChatLane } from "@/lib/chat/turn-timing"
import { logger } from "@/lib/logger"
import { generateConversationTitle } from "@/lib/chat/auto-title"
import { checkDailyBudget } from "@/lib/chat/spend-cap"
import { answerFiledAndWritten } from "@/lib/chat/stop"
import { answerAsText } from "@/lib/chat/return"
import {
  ownerErrorMessage,
  recordUnfinishedTurn,
  unfinishedContent,
  unfinishedKindOf,
  type StepUsage,
  type UnfinishedKind,
} from "@/lib/chat/turn-record"

/*
 * 60 was the old Vercel ceiling. It is now 300 on every plan, and 60 was
 * actively truncating turns: the recorded p99 for this feature is 65s, i.e.
 * the slowest turns were being killed rather than answered. The fixes below
 * (reasoning effort, and the 57s `rankRecipes` walk) are what make turns
 * fast; this is the backstop that turns a slow answer into a late answer
 * instead of no answer at all.
 */
export const maxDuration = 300

/**
 * How many stored messages are replayed when a client delegates its history
 * (see the rebuild below). Twenty is ten turns — past anything an owner is
 * still holding in their head, and well inside the prompt budget that makes
 * `CHAT_REASONING_EFFORT` worth tuning at all.
 */
const HISTORY_MESSAGES = 20

interface ChatRequestBody {
  messages: UIMessage[]
  conversationId?: string
  /**
   * Which page the question was asked from. UNTRUSTED — it is matched against
   * `NAV_TOOL_GROUPS` and anything unrecognised resolves to the full tool set,
   * so the worst a forged value can do is make a turn slower or narrower than
   * it should be. It can never widen access: `tools` is the whole registry
   * either way and every tool owner-scopes inside its own `execute`.
   */
  askScope?: AskRequestScope | null
}

/**
 * The dock's Quick / Careful choice, as OpenAI's reasoning effort. Quick is
 * the route's default (`CHAT_REASONING_EFFORT`, "low" unless the env says
 * otherwise); Careful is one notch up, never more — "high" on gpt-5-mini was
 * measured at over a minute on a four-tool question, which is not an answer
 * an owner waits for.
 */
function reasoningEffortFor(effort: AskRequestScope["effort"]): string {
  return effort === "careful" ? "medium" : CHAT_REASONING_EFFORT
}

/**
 * The result, plus the three things the tool itself does not know: how fresh
 * the table behind it is, what picture its rows draw, and the page of every
 * record in it (`links-for.ts`).
 *
 * An ARRAY result is wrapped in `{ rows }` because neither can be attached to
 * an array. That is a change of shape for the eight tools that return one, and
 * it is also a bug fix: `asOf` used to be attached only to object results, so
 * `getDailySales` — stamped in `TOOL_AS_OF`, and one of the most-called tools
 * in the app — reached the Read row with no freshness at all. The stamp was
 * always right in the cache key (`maxAsOfForTools` reads the source directly);
 * it was the answer that could not show it.
 *
 * A tool that already reports its own `asOf` keeps it: the more specific
 * answer wins.
 */
function withSidecar(
  result: unknown,
  asOf: string | null,
  present: Presentation | null,
  links: AnswerLink[] = [],
): unknown {
  const extra: Record<string, unknown> = {}
  if (asOf) extra.asOf = asOf
  if (present) extra.present = present
  if (links.length > 0) extra.links = links
  if (Object.keys(extra).length === 0) return result

  if (Array.isArray(result)) return { rows: result, ...extra }
  if (result && typeof result === "object") {
    const obj = result as Record<string, unknown>
    return { ...obj, ...extra, ...("asOf" in obj ? { asOf: obj.asOf } : {}) }
  }
  // A string, a number or null has nowhere to carry either. Rare, and the
  // answer is better without a stamp than wrapped in a shape the model has
  // never seen for this tool.
  return result
}

/**
 * The same result without what is only for the screen: the picture, the page
 * addresses, and people's ids (see `toModelOutput`).
 */
function forModel(output: unknown): unknown {
  if (!output || typeof output !== "object" || Array.isArray(output)) return output
  const { present: _present, links: _links, ...rest } = output as Record<string, unknown>
  return JSON.parse(JSON.stringify(rest, (key, value) => (key === "personId" ? undefined : value)))
}

/**
 * GET /api/chat — gets this route ready before the first question.
 *
 * The first question after a quiet spell used to pay for everything a cold
 * start costs: loading this route's code, opening the database connection,
 * reading the freshness stamps and fetching the brief. Measured live on
 * 2026-12-20 that was 2.0 to 2.9 s before the model was even called, and it
 * pushed the brief past its wait, so those questions took the slow lane too.
 * The Ask page calls this once when it opens (`ask-engine-host.tsx`), so the
 * same work is done while the owner is still typing.
 *
 * It answers 204 with nothing in it: no figure, no brief, no model call, and
 * nothing is written. Owner-only and rate-limited like POST. It must live in
 * THIS file: a different route is a different function on Vercel (this one
 * has its own `maxDuration`), and warming that one would warm nothing here.
 */
export async function GET(req: Request) {
  const session = await getServerSession(authOptions)
  if (!session?.user) return new Response(null, { status: 401 })
  if (!hasOwnerAccess(session.user.role)) return new Response(null, { status: 403 })
  const limited = await rateLimit(req, RATE_LIMIT_TIERS.moderate)
  if (limited) return limited

  const ownerId = session.user.id
  const accountId = session.user.accountId
  await Promise.allSettled([
    // The day's spend (memoised a minute) also opens the database connection.
    checkDailyBudget(accountId),
    // The stamps the answer cache keys on, memoised five minutes.
    maxAsOfForTools(Object.keys(chatTools)),
    // The brief the fast lane answers from: memory, Redis, or built now.
    getBusinessBrief(accountId, {
      ownerId,
      ctx: { ownerId, accountId, prisma: chatPrisma, activeTools: null },
      background: runAfter,
    }),
    // The store list and situation snapshot the tool loop's prompt reads.
    buildSystemPrompt(accountId, new Date(), { all: Object.keys(chatTools), active: null }),
  ])
  return new Response(null, { status: 204, headers: { "Cache-Control": "private, no-store" } })
}

/**
 * Streams an LLM reply for the owner-analytics chat. Owner-scoped at every
 * boundary:
 *
 *   - The route reads `ownerId` from the next-auth session, never trusts
 *     anything from the body.
 *   - Every tool's `execute` receives a context with the same `ownerId`.
 *   - Conversation reads/writes go through `getConversation` which throws
 *     on `NOT_OWNED`.
 */

export async function POST(req: Request) {
  /** The request's start: every timing this route reports is measured from here. */
  const t0 = performance.now()
  const session = await getServerSession(authOptions)
  if (!session?.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  if (!hasOwnerAccess(session.user.role)) {
    return NextResponse.json(
      { error: "Chat is owner-only for now" },
      { status: 403 },
    )
  }

  /*
   * The owner gate limits WHO can call this, not HOW OFTEN. Every request
   * here is a billed OpenAI call with a multi-step tool loop behind it and
   * maxDuration 60, so a stuck client retry loop or a stolen session spends
   * real money for as long as it runs. Eleven other routes already use these
   * tiers; this was the expensive one without them.
   *
   * `moderate` (30/min) rather than `strict`: a person asking follow-up
   * questions in a conversation is a normal thing to do, and 2/min would
   * refuse it.
   */
  const ownerId = session.user.id
  const accountId = session.user.accountId

  /*
   * The rate limit, the day's spend and the body are independent reads, so
   * they run together (query rule 4): three round trips in series were the
   * first ~100 ms of every answer. Their verdicts are still applied in the
   * same order — rate limit, then the body, and the budget where it bites.
   */
  const [limited, budget, parsedBody] = await Promise.all([
    rateLimit(req, RATE_LIMIT_TIERS.moderate),
    checkDailyBudget(accountId),
    req.json().then(
      (b) => ({ ok: true as const, body: b as ChatRequestBody }),
      () => ({ ok: false as const }),
    ),
  ])
  if (limited) return limited

  /*
   * The limiter counts requests; this counts dollars. See `spend-cap.ts` for
   * why both are needed.
   *
   * READ HERE, REFUSED LATER. The refusal used to sit at this line, ahead of
   * the answer cache, so an account that reached its cap was turned away from
   * answers that were already computed and cost nothing to serve. The cap
   * exists to stop SPEND; a cache hit is not spend. So the verdict is carried
   * down to `budgetRefusal()` and returned only once the lookup has missed.
   *
   * It is still read before anything is billed: an over-budget turn skips the
   * classifier call below, so the only work it can reach is a Redis get.
   */
  const budgetRefusal = () => {
    logger.warn(
      `[chat] accountId=${accountId} over daily AI budget ` +
        `spent=${budget.spentUsd} budget=${budget.budgetUsd}`,
    )
    // 429 rather than 402 so a client that already backs off on rate limiting
    // backs off on this too, and a sentence a reader can act on rather than a
    // raw failure.
    return NextResponse.json(
      {
        error: "daily_budget_reached",
        message:
          `This account has reached its daily AI limit of $${budget.budgetUsd.toFixed(2)}. ` +
          `Questions work again after midnight.`,
      },
      { status: 429, headers: { "Retry-After": "3600" } },
    )
  }
  if (!parsedBody.ok || !parsedBody.body || typeof parsedBody.body !== "object") {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 })
  }
  const body = parsedBody.body

  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    return NextResponse.json({ error: "messages required" }, { status: 400 })
  }

  // The question, read once. Needed early so the classifier below can start
  // before the conversation work rather than after it.
  const lastMessage = body.messages[body.messages.length - 1]
  const userMessageText =
    lastMessage.role === "user" ? extractText(lastMessage) : ""

  /*
   * THE SPLIT OF WHAT THE READER SENT.
   *
   * `use-ask.ts` sends `${context.sentence}.\n${question}`. The classifier
   * wants the typed words alone — the sentence names a page and a store and
   * would only bias a routing decision the page id already makes. The CACHE
   * wants both, and used to get only the first half: the sentence is where
   * the store and the date range live, so a key built without it made
   * Hollywood's answer and Glendale's answer one entry.
   *
   * Split once, here, so the two consumers cannot disagree about where the
   * boundary is.
   */
  const newlineAt = userMessageText.indexOf("\n")
  const askedQuestion =
    newlineAt >= 0 ? userMessageText.slice(newlineAt + 1) : userMessageText
  const askedScope = newlineAt >= 0 ? userMessageText.slice(0, newlineAt) : null

  /*
   * WHICH SCHEMAS THIS TURN CARRIES — the page's answer, or the classifier's.
   *
   * `activeTools` narrows what is OFFERED to the model for this turn, which is
   * where the token cost lives: all the schemas plus the full routing guide
   * measured about 25k input tokens before the model had read the question,
   * against 9k to 13k for one page's departments, and a reasoning model plans
   * across every schema it is handed. `null` means the page established no
   * department, and the honest answer to that is the full menu rather than a
   * guessed one.
   *
   * A reader who opened Ask from the rail carries no page, and a question
   * that names no department ("who's on tonight?" from the P&L) may not be
   * about the page it was typed on, so the question text is the evidence — one short nano call reads it. Its
   * failures all return null, which is the full menu. It is STARTED here and
   * awaited after the conversation is resolved, so its round trip overlaps
   * that database work instead of following it. An over-budget turn can still
   * reach the cache, but it must not pay the classifier to get there.
   */
  /** The invoice, order, person or day open when this was asked. See `open-record.ts`. */
  const openRecord = openRecordRef(body.askScope?.at)
  let activeTools = activeToolsForPage(body.askScope?.pageId ?? null, askedQuestion)
  if (activeTools && openRecord) {
    activeTools = [...new Set([...activeTools, ...toolsInGroups(RECORD_GROUPS[openRecord.kind])])]
  }
  const classifyPromise =
    !activeTools && userMessageText && !budget.overBudget
      ? classifyToolGroups(askedQuestion, ownerId)
      : Promise.resolve(null)

  // Resolve or create the conversation. `getConversation` throws on
  // NOT_OWNED, which we surface as 403.
  let conversationId = body.conversationId

  /*
   * HISTORY THE SERVER OWNS, FOR A CLIENT THAT SENDS ONLY THE NEW TURN.
   *
   * A caller that names a conversation and posts exactly ONE message is
   * saying: you already have the rest. The Counter Ask surface is that
   * caller — it renders a thread from `Message` rows the server wrote and has
   * no reason to ship them back up the wire on every follow-up.
   *
   * Deliberately narrow. The chat drawer and `/m/chat` post the whole
   * `messages` array, tool parts included, and those parts carry outputs no
   * `Message` row keeps; rebuilding their history from the database would
   * hand the model LESS than it has today. So the rebuild fires only on the
   * one-message shape, and every existing caller keeps its current path.
   */
  let priorMessages: ModelMessage[] = []
  const historyDelegated = Boolean(conversationId) && body.messages.length === 1

  /*
   * STARTED here, AWAITED below the brief, cache and prompt reads it does not
   * depend on (query rule 4). Nothing is WRITTEN to the conversation before
   * it settles: the access check has to pass first.
   */
  const historyRead: Promise<{ messages: ModelMessage[] } | { refused: Response }> = (async () => {
    if (!conversationId) return { messages: [] }
    try {
      if (historyDelegated) {
        // Only the rows the model is replayed: `system` and `tool` rows are
        // plumbing, and the last N turns, not the thread's whole life, are
        // billed as input on every follow-up. The read stops at N.
        const recent = await getRecentHistory(
          chatPrisma,
          accountId,
          conversationId,
          HISTORY_MESSAGES,
        )
        return {
          messages: recent.map((m) => ({
            role: m.role === "user" ? ("user" as const) : ("assistant" as const),
            content: m.content,
          })),
        }
      }
      await assertConversationAccess(chatPrisma, accountId, conversationId)
      return { messages: [] }
    } catch (err) {
      const code = (err as { code?: string }).code
      const status = code === "NOT_OWNED" ? 403 : 404
      return { refused: NextResponse.json({ error: code ?? "not found" }, { status }) }
    }
  })()

  /*
   * THE CONVERSATION AND THE QUESTION ARE WRITTEN ONLY FOR A TURN THAT RUNS.
   *
   * An over-budget turn may still be answered from the cache, but a miss is
   * refused — and creating the thread and storing the question first left an
   * empty "Untitled" conversation (or a question with no answer) behind every
   * refusal. So both are deferred: a turn under budget starts them now, as
   * before, to overlap the work below; an over-budget turn starts them only
   * on a cache hit.
   */
  let conversationPromise: Promise<string> | null = null
  const ensureConversation = (): Promise<string> =>
    (conversationPromise ??= conversationId
      ? Promise.resolve(conversationId)
      : createConversation(chatPrisma, ownerId, accountId).then((c) => {
          conversationId = c.id
          return c.id
        }))

  // Persist the user's latest turn before invoking the model so the
  // conversation reflects what the model saw.
  // ChatTurn truncates to 4KB on each side.
  const userMessageStored = userMessageText.slice(0, 4000)
  let userPersist: Promise<unknown> | null = null
  const persistUserMessage = (): Promise<unknown> =>
    (userPersist ??=
      lastMessage.role === "user" && userMessageText
        ? ensureConversation().then((id) =>
            appendMessage(chatPrisma, {
              conversationId: id,
              role: "user",
              content: userMessageText,
            }).catch((err) => {
              logger.error("[chat] failed to persist user message", err)
              return null
            }),
          )
        : Promise.resolve(null))

  /*
   * How long each tool call's own work took, by call id, measured inside
   * `execute`. The step callback cannot measure this: the SDK runs a step's
   * tools before it reports the step, so a clock started there read 0ms for
   * every call ever stored.
   */
  const toolDurations = new Map<string, number>()

  /*
   * `activeTools` is filled in below, once the page and the classifier have
   * had their say — after this object exists, because the tool wrappers close
   * over it and the narrowing decision needs the question. Every `execute`
   * runs strictly later than that assignment, so `describeSchema` reads the
   * settled value rather than the placeholder.
   */
  const ctx: ChatToolContext = {
    ownerId,
    accountId,
    prisma: chatPrisma,
    activeTools: null,
  }

  // Store names for the addresses under each result. A failed read costs the
  // answer some links, never the answer.
  const linkStores = getAccountStores(accountId).catch(() => [])

  // Wrap each domain tool in the AI SDK `tool()` shape. The owner-scope
  // helpers inside `execute` enforce auth on every call.
  const toolSet: ToolSet = Object.fromEntries(
    Object.values(chatTools).map((t) => [
      t.name,
      tool({
        description: t.description,
        inputSchema: t.parameters,
        execute: async (args: unknown, { toolCallId }: { toolCallId: string }) => {
          const startedAt = performance.now()
          /*
           * The freshness stamp rides along with every result, read in
           * parallel so it costs the turn nothing: a `MAX(syncedAt)` on the
           * table behind the tool, memoised for five minutes.
           *
           * Attached HERE rather than inside 22 tool files so there is one
           * place that decides what an `asOf` means. A tool that already
           * reports its own (`getInventoryStatus` computes one from the
           * count it read) keeps it — the more specific answer wins.
           */
          const [result, asOf] = await Promise.all([
            t.execute(args as never, ctx) as Promise<unknown>,
            asOfForTool(t.name),
          ])
          toolDurations.set(toolCallId, Math.round(performance.now() - startedAt))
          const links = linksFor({ toolName: t.name, args, result, stores: await linkStores, today: businessDay(new Date()) })
          return withSidecar(result, asOf, presentFor(t.name, args, result), links)
        },
        /*
         * WHAT THE MODEL SEES, WHICH IS NOT WHAT THE CLIENT SEES.
         *
         * `present` is a UI object — labels, colours, plot geometry — built
         * from rows the model already has in the same result. Sending it back
         * would pay input tokens for a picture the model cannot read and
         * invite it to retype figures that were already correct.
         *
         * The AI SDK calls this both on the way into this turn and inside
         * `convertToModelMessages` on every replay of it, which is why the
         * route hands the same `toolSet` to both. That is the proposal's own
         * condition for adding a presentation payload at all: "the payload is
         * stripped from what is replayed to the model."
         */
        toModelOutput: ({ output }) => ({
          type: "json",
          value: forModel(output) as JSONValue,
        }),
      }),
    ]),
  )

  /*
   * The tool loop's replay of what the client sent, converted now so a fast
   * attempt that hands over ("needMore") starts the tool loop with its inputs
   * ready: this, the classifier and the system prompt all run alongside the
   * fast call, and the tool loop's own model call is the only thing left.
   */
  const recordLine: Promise<string | null> = openRecord
    ? linkStores
        .then((stores) => describeOpenRecord(openRecord, { accountId, prisma: chatPrisma, stores }))
        // The question still stands without it.
        .catch((err) => {
          logger.warn("[chat] open record not read", err)
          return null
        })
    : Promise.resolve(null)
  /** What the model reads: the question with the open record named above it. Never stored. */
  const askedForModel = recordLine.then((line) => {
    if (!line || newlineAt < 0) return userMessageText
    return `${askedScope}\n${line}\n${askedQuestion}`
  })
  const clientMessagesPromise = askedForModel.then((text) =>
    convertToModelMessages(
      text === userMessageText
        ? body.messages
        : [...body.messages.slice(0, -1), { ...lastMessage, parts: [{ type: "text" as const, text }] }],
      { tools: toolSet },
    ),
  )
  clientMessagesPromise.catch(() => undefined)

  /*
   * THE FAST LANE'S BRIEF, STARTED BEFORE ANYTHING ELSE CAN WAIT ON IT.
   *
   * Almost always an in-memory or Redis read (see `@/lib/chat/brief/cache`).
   * A cold account builds it here, bounded by `BRIEF_WAIT_MS`: a question
   * that would wait longer for the brief goes straight to the tool loop and
   * the build carries on to warm the next one.
   */
  const fastEligible =
    fastLaneEnabled() &&
    !budget.overBudget &&
    lastMessage.role === "user" &&
    askedQuestion.trim().length > 0 &&
    body.askScope?.effort !== "careful" &&
    // The brief holds the business, not one record: "who worked this shift?" needs the look-ups.
    !(openRecord && pointsAtRecord(askedQuestion))
  /** Why the fast lane is not tried, when it is not: recorded on the turn. */
  let fastSkipped: string | null = fastEligible
    ? null
    : !fastLaneEnabled()
      ? "off"
      : body.askScope?.effort === "careful"
        ? "careful"
        : budget.overBudget
          ? "budget"
          : openRecord && askedQuestion.trim()
            ? "record"
            : "no_question"
  const briefStartMs = performance.now()
  const briefRead = fastEligible
    ? getBusinessBrief(accountId, { ownerId, ctx, background: runAfter }).then((r) => r.brief)
    : null
  // A cold build that outlasts the wait keeps going after the response, so
  // the NEXT question finds it cached.
  if (briefRead) runAfter(() => briefRead.catch(() => undefined))
  const briefPromise: Promise<BusinessBrief | null> = briefRead
    ? withTimeout(briefRead, BRIEF_WAIT_MS).then(
        (b) => {
          if (!b) fastSkipped = "brief_wait"
          return b
        },
        (err) => {
          fastSkipped = "brief_error"
          logger.warn("[chat] brief unavailable; tool loop only", err)
          return null
        },
      )
    : Promise.resolve(null)

  /*
   * The classifier is NOT awaited here any more. Only the tool loop needs its
   * answer, and the fast lane must not sit behind a model call it does not
   * use; the system prompt is chained onto it instead, so the tool loop still
   * gets both as early as before.
   */
  const pageTools = activeTools
  const earlierGroups = historyRead.then((h) =>
    "refused" in h
      ? []
      : groupsNamedIn(
          h.messages
            .filter((m) => m.role === "user")
            .slice(-2)
            .map((m) => String(m.content).replace(/^Answering about [^\n]*\n/, ""))
            .join("\n"),
        ),
  )
  let classifiedGroups: Awaited<typeof classifyPromise> = null
  const classified = classifyPromise
    .then(async (groups) => {
      classifiedGroups = groups
      // A follow-up ("what was on that one?") names nothing itself, so the
      // question before it says what the pair of them is about.
      const words = [...groupsNamedIn(askedQuestion), ...(await earlierGroups)]
      if (groups) activeTools = toolsInGroups([...(NAV_TOOL_GROUPS[body.askScope?.pageId ?? ""] ?? []), ...(openRecord ? RECORD_GROUPS[openRecord.kind] : []), ...groups, ...words])
      else if (activeTools) activeTools = [...new Set([...activeTools, ...toolsInGroups(words)])]
      // Settled. `describeSchema` answers "what can you reach?" from this, and
      // the system prompt's routing guide is cut to the same set below, so the
      // three things that tell the model what exists now agree with each other.
      ctx.activeTools = activeTools
      return groups
    })
    .catch(() => null)

  /*
   * THE TURN'S ID IS DECIDED BEFORE THE TURN RUNS.
   *
   * `ChatTurn` is written in `onFinish`, after the stream has closed, so the
   * client could never learn which row its answer became — and a thumb that
   * cannot name its turn has nothing to write to. Minting the id here and
   * stamping it on the message at `finish` (see `messageMetadata` below)
   * lets the footer rate the turn it is under, live, with the same id a
   * restored thread reads back out of the table.
   */
  const chatTurnId = randomUUID()

  /*
   * The system prompt is started here and awaited after the cache lookup, so
   * the store list and situation snapshot it reads overlap the freshness and
   * Redis reads below. A cache hit discards it; both of its reads are memoised
   * for a minute, so the waste is at most one small query.
   */
  const systemPromptStartMs = performance.now()
  const systemPromise = classified.then(() =>
    buildSystemPrompt(accountId, new Date(), {
      all: Object.keys(chatTools),
      active: activeTools,
    }),
  )
  // A hit returns before awaiting it; a rejection there must not go unhandled.
  systemPromise.catch(() => undefined)

  /*
   * THE SAME QUESTION, ASKED AGAIN.
   *
   * Keyed on the account, the typed question, the page, and the newest sync
   * stamp across the tools this turn may read — so the entry invalidates
   * itself when Otter backfills rather than when a timer expires. No stamp
   * means nothing could invalidate it, so it is not looked up and not stored.
   *
   * The hit is replayed as the same UI message stream a live turn produces:
   * the tool parts first (the Read row and the filed return are rebuilt from
   * them, `fileReturn` included — without it a cached answer would render as
   * loose prose), then the text, then the metadata.
   */
  /*
   * ONLY THE FIRST TURN OF A THREAD IS LOOKED UP.
   *
   * Nothing in the key comes from the conversation, so a follow-up's words
   * are all the key has — and "and last month?" is a phrase two unrelated
   * threads can both reach on the same page inside one sync window. Hashing
   * the replayed history would fix the collision and tie the key to how much
   * history a client happened to send; refusing to look up a turn that has
   * any history is smaller, and costs a cache hit only where the words alone
   * were never the whole question.
   *
   * `priorMessages` covers the Counter surfaces, which delegate history;
   * `body.messages.length` covers a caller that posts the thread itself.
   */
  // The page's set, or every tool: the key no longer waits on the classifier
  // (a narrower set only ever gave an older stamp, so this is the stricter key).
  const cacheToolNames = pageTools ?? Object.keys(toolSet)
  /*
   * The freshness stamp and the cache GET are started BEFORE the history read
   * settles, for any one-message post (the only shape that can be eligible);
   * whether the turn really is eligible is known once the history is in. A
   * follow-up wastes at most one memoised stamp read and one Redis GET.
   */
  const maybeCacheable = body.messages.length === 1
  const keyFor = (asOf: string) =>
    answerCacheKey({
      accountId,
      question: askedQuestion,
      scope: openRecord ? `${askedScope ?? ""} ${recordKey(openRecord)}` : askedScope,
      pageId: body.askScope?.pageId ?? null,
      effort: body.askScope?.effort ?? null,
      businessDay: businessDay(new Date()),
      dataAsOf: asOf,
    })
  const dataAsOfPromise = maybeCacheable ? maxAsOfForTools(cacheToolNames).catch(() => null) : Promise.resolve(null)
  const cacheHitPromise = dataAsOfPromise.then((asOf) =>
    asOf && askedQuestion && !body.askScope?.fresh ? readCachedAnswer(keyFor(asOf)).catch(() => null) : null,
  )

  const historyResult = await historyRead
  if ("refused" in historyResult) return historyResult.refused
  priorMessages = historyResult.messages
  if (!budget.overBudget) {
    // Started as soon as access is confirmed, so it overlaps the cache lookup.
    // A failure to create the conversation surfaces at the await below.
    ensureConversation().catch(() => undefined)
    persistUserMessage().catch(() => undefined)
  }

  const cacheEligible = priorMessages.length === 0 && maybeCacheable
  const dataAsOf = cacheEligible ? await dataAsOfPromise : null
  const cacheKey = dataAsOf ? keyFor(dataAsOf) : null
  if (cacheKey && askedQuestion && !body.askScope?.fresh) {
    const hit = await cacheHitPromise
    if (hit) {
      const servedAt = Date.now()
      conversationId = await ensureConversation()
      const userPersistPromise = persistUserMessage()
      // The turn still becomes a row: a cached answer that never reached the
      // thread would vanish when the reader reopened it, and a thumb needs a
      // ChatTurn to write to.
      try {
        await chatPrisma.chatTurn.create({
          data: {
            id: chatTurnId,
            conversationId: conversationId!,
            userId: ownerId,
            userMessage: userMessageStored,
            assistantMessage: hit.text.slice(0, 4000),
            toolsUsed: hit.toolCalls.map((t) => t.toolName),
            status: "OK",
            finishReason: "cached",
          },
        })
        await userPersistPromise
        await appendMessage(chatPrisma, {
          conversationId: conversationId!,
          role: "assistant",
          content: hit.text,
          toolCalls: hit.toolCalls.map((t) => ({
            toolName: t.toolName,
            args: t.input,
            result: t.output,
            durationMs: 0,
          })),
        })
        /*
         * A NEW THREAD ANSWERED FROM THE CACHE STILL GETS ITS NAME. The live
         * path titles the thread in `onFinish` from the verdict the model
         * filed; a hit never reaches `onFinish`, and before this the rail
         * showed "Untitled" for good on exactly the turns that were fastest.
         * The cached `fileReturn` output carries the same verdict, so the
         * same rule applies — and no model is asked, which is the point.
         */
        const conv = await chatPrisma.conversation.findUnique({
          where: { id: conversationId! },
          select: { title: true },
        })
        if (!conv?.title) {
          const filed = hit.toolCalls.find((t) => t.toolName === "fileReturn")
          const v = (filed?.output as { verdict?: unknown } | null | undefined)?.verdict
          const title = verdictTitle(typeof v === "string" ? v : null)
          if (title) await setConversationTitle(chatPrisma, conversationId!, title)
        }
      } catch (err) {
        logger.error("[chat] failed to persist a cached turn (non-fatal)", err)
      }

      const stream = createUIMessageStream({
        execute: ({ writer }) => {
          for (const tc of hit.toolCalls) {
            const toolCallId = randomUUID()
            writer.write({
              type: "tool-input-available",
              toolCallId,
              toolName: tc.toolName,
              input: tc.input,
            })
            writer.write({ type: "tool-output-available", toolCallId, output: tc.output })
          }
          const textId = randomUUID()
          writer.write({ type: "text-start", id: textId })
          writer.write({ type: "text-delta", id: textId, delta: hit.text })
          writer.write({ type: "text-end", id: textId })
          writer.write({
            type: "message-metadata",
            messageMetadata: {
              chatTurnId,
              // What THIS turn cost and took, which is the honest reading:
              // the reader is told it was answered earlier, not that a model
              // ran for nothing.
              durationMs: Date.now() - servedAt,
              costUsd: 0,
              cached: true,
              cachedAt: hit.storedAt,
            },
          })
        },
      })
      logger.info(
        `[chat] ownerId=${ownerId} convId=${conversationId} CACHE HIT ` +
          `pageId=${body.askScope?.pageId ?? "none"} tools=${hit.toolCalls.length} ` +
          `servedMs=${Date.now() - servedAt}`,
      )
      const cachedResponse = createUIMessageStreamResponse({ stream })
      cachedResponse.headers.set("x-conversation-id", conversationId!)
      cachedResponse.headers.set("x-chat-turn-id", chatTurnId)
      return cachedResponse
    }
  }

  // The lookup missed, so answering from here costs money. This is where the
  // cap bites.
  if (budget.overBudget) return budgetRefusal()

  conversationId = await ensureConversation()
  const userPersistPromise = persistUserMessage()

  /*
   * THE TOOL LOOP — every question the fast lane does not answer.
   *
   * A closure rather than inline code because it now starts from two places:
   * directly (fast lane off, Careful, no brief) and after a fast attempt that
   * said the brief could not answer (`lane: "escalated"`).
   */
  interface ToolLoopRun {
    lane: ChatLane
    escalation: string | null
    /** What the fast attempt cost, once its usage is known; 0 before. */
    fastCostUsd: () => number
  }
  const startToolLoop = async (loop: ToolLoopRun) => {
    const requestStartMs = performance.now()
    /*
     * The guide is cut to the same set as the schemas. Before this, the prompt
     * named all 58 tools on a turn that might be carrying nine, and told the
     * model not to refuse without checking a catalogue that named 55 — so a
     * question outside the narrowed department had no honest answer available
     * to it. See `renderToolGuide`.
     */
    const system = await systemPromise
    const systemPromptMs = Math.round(performance.now() - systemPromptStartMs)

    // First-token latency captured from the first `text-delta` chunk.
    const streamStartMs = performance.now()
    let firstTokenMs: number | null = null
    let firstTokenFromRequestMs: number | null = null

    // Captured per-step so we can persist tool-call provenance alongside
    // the assistant's final text.
    const capturedToolCalls: Array<{
      toolName: string
      args: unknown
      result: unknown
      durationMs: number
    }> = []
    let capturedToolErrors: Record<string, string> = {}
    /** The last `fileReturn` verdict the model filed this turn, for the title. */
    let filedVerdict: string | null = null
    /** When each model step finished, from the start of the stream. */
    const stepEndMs: number[] = []
    /** The same moments from the REQUEST's start, and when the loop's first call began. */
    const stepEndFromRequestMs: number[] = []
    const loopStartFromRequestMs = Math.round(performance.now() - t0)
    const turnStartMs = Date.now()

    /*
     * `tools` is not decoration here. `convertToModelMessages` is where a PRIOR
     * turn's tool results are turned back into model messages, and it is the
     * only thing that will call each tool's `toModelOutput` on them — without
     * the same `toolSet`, every presentation payload this turn ever built would
     * be replayed into the prompt in full, on every following turn.
     */
    const modelMessages = [...priorMessages, ...(await clientMessagesPromise)]

    /*
     * THE TEXT THE OWNER SAW, STEP BY STEP.
     *
     * `onFinish`'s `text` is the LAST step's text only. A turn that writes a
     * line, calls a tool and then writes the answer showed the owner both, and
     * the stored answer used to keep only the second. Every streamed delta is
     * collected here — finished steps, plus the step in flight, so a turn that
     * is stopped or fails keeps what had already reached the screen.
     */
    const shownSteps: string[] = []
    let shownCurrent = ""
    const shownText = () =>
      [...shownSteps, shownCurrent]
        .map((t) => t.trim())
        .filter(Boolean)
        .join("\n\n")
    /** Each finished step's usage — what OpenAI has already billed. */
    const stepUsages: StepUsage[] = []
    /** One record per turn: whichever of finish / abort / error comes first. */
    let turnRecorded = false

    /** Stopped or failed: see `recordUnfinishedTurn` in `@/lib/chat/turn-record`. */
    const recordUnfinished = async (
      kind: UnfinishedKind,
      usages: StepUsage[],
      error: unknown,
    ) => {
      if (turnRecorded) return
      turnRecorded = true
      await recordUnfinishedTurn(prisma, chatPrisma, {
        kind,
        usages,
        error,
        shown: shownText(),
        chatTurnId,
        conversationId: conversationId!,
        ownerId,
        userMessage: userMessageStored,
        model: CHAT_ROUTING_MODEL,
        durationMs: Date.now() - turnStartMs,
        toolCalls: capturedToolCalls,
        toolErrors: capturedToolErrors,
        userPersisted: userPersistPromise,
      })
    }

    const result = streamText({
      model: openai(CHAT_ROUTING_MODEL),
      // The reader's stop button and a closed tab both abort the request; the
      // model call stops with it instead of running (and billing) to the end.
      abortSignal: req.signal,
      // A provider that goes quiet, or a turn that never settles, ends here
      // instead of spinning until the function's own limit.
      timeout:
        body.askScope?.effort === "careful"
          ? { totalMs: 120_000, chunkMs: 60_000 }
          : { totalMs: 60_000, chunkMs: 25_000 },
      system,
      messages: modelMessages,
      tools: toolSet,
      // Undefined, not null: the SDK reads "absent" as "all of them".
      ...(activeTools ? { activeTools } : {}),
      /*
       * REASONING EFFORT IS THE LARGEST SINGLE LEVER ON THIS ROUTE, AND IT WAS
       * UNSET.
       *
       * `CHAT_ROUTING_MODEL` is gpt-5-mini, a reasoning model, and an unset
       * effort means `medium`: the model thinks before every tool decision and
       * again before it writes, and none of that is streamed, so the owner
       * watches a spinner for the whole of it. Measured in-process against the
       * real prompt, the real 58 tools and the real database, three questions
       * per setting, total turn time:
       *
       *   medium (the default we were shipping)   39.0s  38.0s
       *   low                                     22.4s  27.2s
       *   minimal                                 13.3s  14.6s
       *
       * `low` rather than `minimal`. Minimal is roughly twice as fast again,
       * but it degraded tool routing in the same run: it called `compareSales`
       * AND `getDailySales` for one question, and `rankRecipes` twice for
       * another, which is how a fast model turns into a slow turn. `low` held
       * the same tool choices as `medium` on every question tried while cutting
       * the wait roughly in half.
       *
       * Overridable without a deploy: set `CHAT_REASONING_EFFORT` to compare
       * settings against the same account.
       */
      providerOptions: {
        openai: {
          reasoningEffort: reasoningEffortFor(body.askScope?.effort),
          // A step that needs three lookups asks for all three at once; the SDK
          // runs a step's tool calls concurrently. On by default at OpenAI, said
          // here so nobody turns it off without seeing this.
          parallelToolCalls: true,
        },
      },
      /*
       * The turn ends when the answer is filed AND written (see `stop.ts`), or
       * at fifteen steps as the backstop. The first saves the third model call
       * a turn used to make just to write the paragraph.
       */
      stopWhen: [answerFiledAndWritten, stepCountIs(15)],
      /*
       * THE STEP THAT WRITES THE ANSWER DOES NOT THINK FIRST (Quick only).
       *
       * Once a step's look-ups have all come back, what is left is filing the
       * verdict and figures and writing the paragraph from rows the model
       * already holds. See `CHAT_WRITE_REASONING_EFFORT`. A step whose
       * look-ups failed, or that only read the catalogue (`describeSchema`),
       * still has choosing to do and keeps the turn's own effort.
       */
      prepareStep: ({ steps }) => {
        if (body.askScope?.effort === "careful") return undefined
        if (CHAT_WRITE_REASONING_EFFORT === reasoningEffortFor(body.askScope?.effort)) return undefined
        const last = steps.at(-1)
        if (!last) return undefined
        const failed = (last.content ?? []).some((p) => (p as { type?: string }).type === "tool-error")
        const read = last.toolResults.filter((r) => r.toolName !== "describeSchema" && r.toolName !== "fileReturn")
        if (failed || read.length === 0) return undefined
        return {
          providerOptions: {
            openai: { reasoningEffort: CHAT_WRITE_REASONING_EFFORT, parallelToolCalls: true },
          },
        }
      },
      onChunk: ({ chunk }) => {
        if (chunk.type === "text-delta") {
          if (firstTokenMs === null) {
            firstTokenMs = Math.round(performance.now() - streamStartMs)
            firstTokenFromRequestMs = Math.round(performance.now() - t0)
          }
          shownCurrent += chunk.text
        }
      },
      onStepFinish: ({ toolResults, content, usage }) => {
        stepEndMs.push(Math.round(performance.now() - streamStartMs))
        stepEndFromRequestMs.push(Math.round(performance.now() - t0))
        stepUsages.push(usage as StepUsage)
        if (shownCurrent.trim()) shownSteps.push(shownCurrent)
        shownCurrent = ""
        for (const tr of toolResults) {
          if (tr.toolName === "fileReturn") {
            const v = (tr.output as { verdict?: unknown } | null)?.verdict
            if (typeof v === "string" && v.trim()) filedVerdict = v.trim()
          }
          capturedToolCalls.push({
            toolName: tr.toolName,
            args: tr.input,
            result: tr.output,
            durationMs: toolDurations.get(tr.toolCallId) ?? 0,
          })
        }
        // AI SDK v6 surfaces tool errors as `tool-error` parts in `step.content`,
        // NOT as a property on `toolResults`. See `node_modules/ai/dist/index.d.ts`
        // (ContentPart union ~line 560, TypedToolError ~line 488).
        // A lookup that came back in THIS step settles its earlier misses; one
        // that failed beside a success in the same step does not.
        const came = toolResults.map((tr) => tr.toolName)
        capturedToolErrors = openFailures(capturedToolErrors, { after: came })
        for (const part of content ?? []) {
          const p = part as { type?: string; toolName?: string; error?: unknown }
          if (p.type === "tool-error" && p.toolName) {
            capturedToolErrors[p.toolName] = String(p.error).slice(0, 1000)
            // Logged in full here: a miss the turn recovers from leaves no other trace.
            logger.warn(`[chat] tool ${p.toolName} failed: ${capturedToolErrors[p.toolName]}`)
          }
        }
        capturedToolErrors = openFailures(capturedToolErrors, {
          ever: capturedToolCalls.map((c) => c.toolName),
        })
      },
      /*
       * `totalUsage`, not `usage`. The SDK's `usage` is the LAST step only, and
       * a turn is three or four steps, so `AiUsageEvent` was recording about a
       * third of each turn's tokens — and the daily spend cap, which sums that
       * table, was under-counting by the same factor. The footer already used
       * `totalUsage`, so the two figures now agree.
       */
      onFinish: async ({ totalUsage: usage, finishReason }) => {
        if (turnRecorded) return
        turnRecorded = true
        // Every step's text, as the owner read it — not the last step alone.
        const text = shownText()
        const totalMs = Math.round(performance.now() - requestStartMs)
        const toolMs = capturedToolCalls.map((c) => c.durationMs)
        // Cached input tokens live on `usage.inputTokenDetails.cacheReadTokens`
        // in AI SDK v6 (`LanguageModelUsage` ~line 267 of ai/dist/index.d.ts);
        // `usage.cachedInputTokens` is the deprecated alias kept as a fallback.
        const usageObj = usage as
          | {
              inputTokenDetails?: { cacheReadTokens?: number }
              cachedInputTokens?: number
            }
          | undefined
        const cachedTokens =
          usageObj?.inputTokenDetails?.cacheReadTokens ??
          usageObj?.cachedInputTokens ??
          0
        const promptTokens = (usage as { inputTokens?: number } | undefined)
          ?.inputTokens
        const completionTokens = (usage as { outputTokens?: number } | undefined)
          ?.outputTokens
        logger.info(
          `[chat] ownerId=${ownerId} convId=${conversationId} ` +
            `systemPromptMs=${systemPromptMs} firstTokenMs=${firstTokenMs ?? "n/a"} ` +
            `totalMs=${totalMs} steps=${stepEndMs.length} stepEndMs=[${stepEndMs.join(",")}] ` +
            `tools=${capturedToolCalls.length} ` +
            `toolMs=[${toolMs.join(",")}] ` +
            `inputTokens=${promptTokens ?? "n/a"} cachedTokens=${cachedTokens} ` +
            // The lever and its effect on one line: which page narrowed the
            // menu, how many schemas that left, and what the prompt then cost.
            `pageId=${body.askScope?.pageId ?? "none"} ` +
            `classified=${classifiedGroups ? (classifiedGroups as string[]).join("+") : "no"} ` +
            `lane=${loop.lane}${loop.escalation ? ` why=${JSON.stringify(loop.escalation)}` : ""} ` +
            `activeTools=${activeTools ? activeTools.length : Object.keys(toolSet).length}`,
        )

        // The one save the reader waits for: a queued follow-up is sent the
        // moment this stream closes, and it reads this answer back as history.
        const saving = (async () => {
          try {
            await userPersistPromise
            await appendMessage(chatPrisma, {
              conversationId: conversationId!,
              role: "assistant",
              content: text,
              toolCalls: capturedToolCalls,
            })
          } catch (err) {
            logger.error("[chat] failed to persist assistant message", err)
          }
        })()
        // Kept alive on its own too: a reader who leaves now ends the request.
        runAfter(() => saving)
        await saving

        // Everything else is recorded after the response. The stream stays open
        // until this callback returns, so naming the chat (a model call of its
        // own) used to hold a finished answer on "writing".
        const durationMs = Date.now() - turnStartMs
        const turnTotalMs = performance.now() - t0
        runAfter(async () => {
          // Record token usage. Wrapper never throws — returns null on failure.
          const aiUsageEventId = await recordAiUsage({
            feature: "chat",
            provider: "openai",
            model: CHAT_ROUTING_MODEL,
            inputTokens: promptTokens ?? 0,
            outputTokens: completionTokens ?? 0,
            cachedTokens,
            userId: ownerId,
            durationMs,
          })

          // Classify the turn.
          let status: "OK" | "EMPTY" | "TRUNCATED" | "REFUSED" | "TOOL_FAILED" = "OK"
          if (Object.keys(capturedToolErrors).length > 0) status = "TOOL_FAILED"
          else if (finishReason === "length") status = "TRUNCATED"
          else if (finishReason === "content-filter") status = "REFUSED"
          else if (!text || text.trim().length === 0) status = "EMPTY"

          try {
            await prisma.chatTurn.create({
              data: {
                id: chatTurnId,
                conversationId: conversationId!,
                userId: ownerId,
                userMessage: userMessageStored,
                assistantMessage: String(text ?? "").slice(0, 4000),
                toolsUsed: capturedToolCalls.map((c) => c.toolName),
                aiUsageEventId,
                status,
                // The model's reason, then which lane ran and how fast — see
                // `@/lib/chat/turn-timing` (no schema change).
                finishReason: encodeTurnTiming(finishReason ?? null, {
                  lane: loop.lane,
                  firstTokenMs: firstTokenFromRequestMs,
                  firstPartMs: firstTokenFromRequestMs,
                  totalMs: turnTotalMs,
                  escalation: loop.escalation,
                  skipped: loop.lane === "tools" ? fastSkipped : null,
                  loopStartMs: loopStartFromRequestMs,
                  stepEndMs: stepEndFromRequestMs,
                }),
                toolErrors:
                  Object.keys(capturedToolErrors).length > 0
                    ? (capturedToolErrors as Prisma.InputJsonValue)
                    : Prisma.DbNull,
              },
            })
          } catch (err) {
            logger.error("[chat] failed to write ChatTurn (non-fatal)", err)
          }

          /*
           * Store the answer only if it is safe to serve again.
           *
           * `everyToolStamped` against the tools ACTUALLY read, not the ones
           * offered: one unstamped source and there is no moment that could
           * invalidate the entry, so no TTL would be honest. A failed, stopped or
           * empty turn is never stored — a cache that can serve a failure turns
           * one bad minute into a permanent answer.
           */
          const readNames = capturedToolCalls.map((t) => t.toolName)
          if (
            cacheKey &&
            status === "OK" &&
            text.trim().length > 0 &&
            Object.keys(capturedToolErrors).length === 0 &&
            readNames.length > 0 &&
            everyToolStamped(readNames)
          ) {
            await writeCachedAnswer(cacheKey, {
              text,
              toolCalls: capturedToolCalls.map((t) => ({
                toolName: t.toolName,
                input: t.args,
                output: t.result,
              })),
              costUsd: null,
              storedAt: new Date().toISOString(),
            })
          }

          // Auto-title on the first assistant turn. Non-fatal: a failure here
          // leaves the conversation as "Untitled" and the user can rename
          // manually.
          try {
            const conv = await chatPrisma.conversation.findUnique({
              where: { id: conversationId! },
              select: { title: true },
            })
            if (!conv?.title) {
              const firstUser = extractText(lastMessage)
              // THE TITLE IS THE VERDICT. The rail used to show a nano-model's
              // summary of the exchange ("food cost zero due to no sales"), which
              // is the model's note to itself. The verdict the answer filed is
              // the sentence the owner already read as the headline, so it is
              // the name they will scan for; the summary model is only asked
              // when no return was filed.
              const title = verdictTitle(filedVerdict) ?? (await generateConversationTitle(firstUser, text, ownerId)) ?? verdictTitle(firstUser)
              if (title) {
                await setConversationTitle(chatPrisma, conversationId!, title)
              }
            }
          } catch (err) {
            logger.error("[chat] auto-title path failed (non-fatal)", err)
          }
        })
      },
      // Stopped: the steps that finished were billed and are recorded; what the
      // owner had read is kept, marked as stopped.
      onAbort: ({ steps }) => {
        const usages =
          steps.length >= stepUsages.length ? steps.map((st) => st.usage as StepUsage) : stepUsages
        // The SDK ends a turn over its time the same way as one the reader
        // stopped. Only the reader's own is "you stopped this".
        if (req.signal.aborted) runAfter(() => recordUnfinished("STOPPED", usages, null))
        else runAfter(() => recordUnfinished("ERROR", usages, new Error("The turn timed out")))
      },
      // Failed mid-stream. `streamText` does not throw: a model or stream error
      // arrives here, never at a try/catch around the call.
      onError: ({ error }) => {
        runAfter(() => recordUnfinished(unfinishedKindOf(error), stepUsages, error))
      },
    })
    /*
     * Run the turn to its end even if nobody reads the response, so `onFinish`
     * (or `onAbort` / `onError`) always fires and the turn is recorded. Errors
     * are recorded by `onError` above; this only keeps them from going unhandled.
     */
    void Promise.resolve(
      result.consumeStream({ onError: () => undefined }),
    ).catch(() => undefined)

    /*
     * WHAT THE TURN COST, ON THE TURN.
     *
     * The footer under an answer prints "$0.004 · 5.8s" and it prints the
     * figures `AiUsageEvent` records — not an estimate the client made. The
     * usage is only known at `finish`, so it rides the message as metadata:
     * `useAsk` reads it off `message.metadata`, and the adapter reads the same
     * three fields back off `ChatTurn` + `AiUsageEvent` for a restored thread.
     * One shape (`AskTurnMeta`), two sources, same numbers.
     */
    const uiOptions = {
      // The SDK's default is "An error occurred." — a sentence nobody can act on.
      onError: ownerErrorMessage,
      messageMetadata: ({ part }: { part: { type: string; totalUsage?: unknown; finishReason?: string } }) => {
        if (part.type !== "finish") return undefined
        const usage = part.totalUsage as
          | {
              inputTokens?: number
              outputTokens?: number
              inputTokenDetails?: { cacheReadTokens?: number }
              cachedInputTokens?: number
            }
          | undefined
        const cached = usage?.inputTokenDetails?.cacheReadTokens ?? usage?.cachedInputTokens ?? 0
        return {
          chatTurnId,
          durationMs: Date.now() - turnStartMs,
          // Which lane ran and how fast, from the request's start.
          lane: loop.lane,
          firstTokenMs: firstTokenFromRequestMs,
          firstPartMs: firstTokenFromRequestMs,
          totalMs: Math.round(performance.now() - t0),
          // The sources that did not come back, by tool name, so the answer can
          // say which half of the question they took with them — and WHY each
          // one went. The messages were already being written to
          // `ChatTurn.toolErrors`; only the names reached the screen, so every
          // failure read as the same three words.
          failed: Object.keys(capturedToolErrors),
          ...(part.finishReason === "length" ? { cut: true } : {}),
          failedReasons: capturedToolErrors,
          // An escalated turn also paid for the fast attempt that handed over.
          costUsd:
            computeCostUsd(CHAT_ROUTING_MODEL, usage?.inputTokens ?? 0, usage?.outputTokens ?? 0, cached) +
            loop.fastCostUsd(),
        }
      },
    }
    return { result, uiOptions }
  }

  const brief = await briefPromise
  const briefWaitMs = Math.round(performance.now() - briefStartMs)

  if (!brief) {
    const { result, uiOptions } = await startToolLoop({ lane: "tools", escalation: null, fastCostUsd: () => 0 })
    const response = createUIMessageStreamResponse({ stream: sayTimeouts(result.toUIMessageStream(uiOptions), req.signal) })
    return withTurnHeaders(response, conversationId!, chatTurnId)
  }

  /*
   * THE FAST LANE.
   *
   * One streamed call over the brief. Its first field says whether the brief
   * can answer; "needMore" (or a timeout, or an error) hands the question to
   * the tool loop inside the SAME response, so the reader sees one answer
   * either way and never a guess. See `@/lib/chat/fast-lane/run`.
   */
  const history = [
    ...priorMessages.map((m) => ({
      role: m.role === "user" ? ("user" as const) : ("assistant" as const),
      content: typeof m.content === "string" ? m.content : "",
    })),
    ...body.messages.slice(0, -1).map((m) => ({
      role: m.role === "user" ? ("user" as const) : ("assistant" as const),
      content: extractText(m),
    })),
  ].filter((m) => m.content.trim().length > 0)

  const stream = createUIMessageStream({
    onError: ownerErrorMessage,
    execute: async ({ writer }) => {
      const laneStartMs = performance.now() - t0
      const decision = await runFastLane({
        model: openai(CHAT_FAST_MODEL),
        brief,
        history,
        question: await askedForModel,
        abortSignal: req.signal,
        // Same key per account so its brief prefix lands on a warm cache; a
        // hash, so the account id itself is not sent to OpenAI.
        promptCacheKey: `chat-fast:${createHash("sha256").update(accountId).digest("hex").slice(0, 16)}`,
        reasoningEffort: CHAT_FAST_REASONING_EFFORT,
      })

      /** The fast attempt gave no answer: book what it cost and let the tool loop answer. */
      const escalate = async (attempt: { reason: string; decisionMs: number; usage: Promise<FastUsage> }) => {
        let fastCost = 0
        const fastUsagePromise = attempt.usage.then((u) => {
          fastCost = computeCostUsd(CHAT_FAST_MODEL, u.inputTokens, u.outputTokens, u.cachedTokens)
          return u
        })
        // The attempt is billed; it is recorded on its own row so the spend
        // cap and the usage page see it.
        runAfter(() => recordFastUsage(fastUsagePromise, Math.round(attempt.decisionMs), ownerId))
        logger.info(
          `[chat] ownerId=${ownerId} convId=${conversationId} fast lane escalated ` +
            `why=${JSON.stringify(attempt.reason)} decisionMs=${attempt.decisionMs} briefWaitMs=${briefWaitMs}`,
        )
        const { result, uiOptions } = await startToolLoop({
          lane: "escalated",
          escalation: attempt.reason,
          fastCostUsd: () => fastCost,
        })
        writer.merge(sayTimeouts(result.toUIMessageStream(uiOptions), req.signal))
      }

      if (decision.kind === "escalate") {
        await escalate(decision)
        return
      }

      const r = await decision.emit(writer)
      if (r.nothingShown) {
        await escalate({ reason: "failed: broke before the answer began", decisionMs: r.totalMs, usage: Promise.resolve(r.usage) })
        return
      }
      const totalMs = Math.round(performance.now() - t0)
      const firstTokenMs = r.firstTokenMs === null ? null : Math.round(laneStartMs + r.firstTokenMs)
      const firstPartMs = r.firstPartMs === null ? null : Math.round(laneStartMs + r.firstPartMs)
      const costUsd = computeCostUsd(CHAT_FAST_MODEL, r.usage.inputTokens, r.usage.outputTokens, r.usage.cachedTokens)
      writer.write({
        type: "message-metadata",
        messageMetadata: {
          chatTurnId,
          durationMs: totalMs,
          costUsd,
          cached: false,
          failed: [],
          failedReasons: {},
          ...(r.finishReason === "length" || r.outcome === "error" ? { cut: true } : {}),
          lane: "fast",
          firstTokenMs,
          firstPartMs,
          totalMs,
          briefAsOf: brief.asOf,
          unchecked: r.unchecked,
        },
      })
      logger.info(
        `[chat] ownerId=${ownerId} convId=${conversationId} lane=fast ` +
          `briefWaitMs=${briefWaitMs} firstTokenMs=${firstTokenMs ?? "n/a"} firstPartMs=${firstPartMs ?? "n/a"} ` +
          `totalMs=${totalMs} inputTokens=${r.usage.inputTokens} cachedTokens=${r.usage.cachedTokens} ` +
          `outputTokens=${r.usage.outputTokens}${r.usage.estimated ? " usage=estimated" : ""} ` +
          `outcome=${r.outcome} unchecked=${r.unchecked.length}`,
      )
      if (r.unchecked.length > 0) {
        logger.warn(`[chat] fast answer printed amounts not in the brief: ${r.unchecked.join(", ")}`)
      }

      /*
       * The answer as the reader saw it — verdict, figures, paragraph — so a
       * follow-up ("and the week before?") is asked against the figure, not
       * just the paragraph under it. The thread's row keeps the paragraph
       * (the verdict and figures are drawn from its filed return, and
       * `getRecentHistory` replays all three); with no paragraph it holds the
       * verdict and figures, so the answer is never stored empty and dropped.
       */
      const text = answerAsText(r.filed, r.prose)
      // One that broke or ran out of room keeps the unfinished note, as the
      // tool loop's does: reopened, it says so, and the model is told too.
      const broke = r.outcome === "error" || (r.outcome === "ok" && r.finishReason === "length")
      const words = r.prose.trim() ? r.prose : text
      const stored =
        r.outcome === "stopped" ? unfinishedContent(words, "STOPPED") : broke ? unfinishedContent(words, "ERROR") : words
      // Saved before the stream closes: a queued follow-up is sent the moment it
      // does, and reads this answer back as history.
      const saving = (async () => {
        try {
          await userPersistPromise
          await appendMessage(chatPrisma, {
            conversationId: conversationId!,
            role: "assistant",
            content: stored,
            toolCalls: r.toolCalls.map((t) => ({
              toolName: t.toolName,
              args: t.input,
              result: t.output,
              durationMs: 0,
            })),
          })
        } catch (err) {
          logger.error("[chat] failed to persist fast answer (non-fatal)", err)
        }
      })()
      // Kept alive on its own too: a reader who leaves now ends the request.
      runAfter(() => saving)
      await saving

      // The rest is recorded after the response, so the reader's stream closes now.
      runAfter(async () => {
        const verdict = typeof r.filed.verdict === "string" ? r.filed.verdict : null
        const aiUsageEventId = await recordAiUsage({
          // A stopped or failed call never reports usage; it is booked from
          // the prompt's size, under its own name so the estimate is visible.
          feature: r.usage.estimated ? "chat-fast-estimated" : "chat-fast",
          provider: "openai",
          model: CHAT_FAST_MODEL,
          inputTokens: r.usage.inputTokens,
          outputTokens: r.usage.outputTokens,
          cachedTokens: r.usage.cachedTokens,
          userId: ownerId,
          durationMs: totalMs,
        })
        // A stopped or failed answer is never recorded as OK, whatever it showed.
        const status =
          r.outcome === "stopped"
            ? "STOPPED"
            : r.outcome === "error"
              ? "ERROR"
              : r.finishReason === "length"
                ? "TRUNCATED"
                : text.trim()
                  ? "OK"
                  : "EMPTY"
        try {
          await prisma.chatTurn.create({
            data: {
              id: chatTurnId,
              conversationId: conversationId!,
              userId: ownerId,
              userMessage: userMessageStored,
              assistantMessage: text.slice(0, 4000),
              toolsUsed: r.toolCalls.map((t) => t.toolName),
              aiUsageEventId,
              status,
              finishReason: encodeTurnTiming(
                r.outcome === "stopped" ? "aborted" : r.outcome === "error" ? "error" : r.finishReason,
                { lane: "fast", firstTokenMs, firstPartMs, totalMs },
              ),
              toolErrors: Prisma.DbNull,
            },
          })
        } catch (err) {
          logger.error("[chat] failed to write fast ChatTurn (non-fatal)", err)
        }
        try {
          const conv = await chatPrisma.conversation.findUnique({
            where: { id: conversationId! },
            select: { title: true },
          })
          if (!conv?.title) {
            const title = verdictTitle(verdict) ?? verdictTitle(extractText(lastMessage))
            if (title) await setConversationTitle(chatPrisma, conversationId!, title)
          }
        } catch (err) {
          logger.error("[chat] failed to title a fast answer (non-fatal)", err)
        }
      })
    },
  })
  return withTurnHeaders(createUIMessageStreamResponse({ stream }), conversationId!, chatTurnId)
}

/** A turn ended by its time limit reads as an error with a reason, not as a stream that just stops. */
function sayTimeouts(stream: ReadableStream<UIMessageChunk>, signal: AbortSignal): ReadableStream<UIMessageChunk> {
  return stream.pipeThrough(
    new TransformStream<UIMessageChunk, UIMessageChunk>({
      transform(chunk, controller) {
        controller.enqueue(
          chunk.type === "abort" && !signal.aborted ? { type: "error", errorText: SLOW_SENTENCE } : chunk,
        )
      },
    }),
  )
}

/**
 * How long a question waits for a brief that is not cached anywhere before it
 * gives up on the fast lane and goes to the tool loop. The build keeps going
 * (in `after()`) and warms the next question.
 *
 * 1 s. It was 300 ms, and on a cold instance the first Redis GET alone can
 * outlast that: of 20 live questions before 2026-12-22, four gave up on it and
 * took 7 to 10 s through the look-ups, where the brief answers in about 1.5 s.
 * The look-ups' own preparation runs during the wait, so little is lost when
 * the brief really is missing. Not the 2.5 s it once was: past a second the
 * brief is being built from scratch.
 */
const BRIEF_WAIT_MS = Number(process.env.CHAT_BRIEF_WAIT_MS ?? "1000")

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    p,
    new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), ms)
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer)
  })
}

/**
 * Work that must outlive the response: Next's `after()` inside a request,
 * a plain floating promise anywhere `after()` is not available (scripts,
 * tests).
 */
function runAfter(task: () => Promise<unknown>): void {
  try {
    after(task)
  } catch {
    void task().catch(() => undefined)
  }
}

async function recordFastUsage(
  usage: Promise<FastUsage | null>,
  durationMs: number,
  userId: string,
): Promise<void> {
  const u = await usage
  if (!u) return
  await recordAiUsage({
    // Timed out or failed: aborted before the provider reported usage, so it
    // is an estimate from the prompt's size, booked under its own name.
    feature: u.estimated ? "chat-fast-estimated" : "chat-fast",
    provider: "openai",
    model: CHAT_FAST_MODEL,
    inputTokens: u.inputTokens,
    outputTokens: u.outputTokens,
    cachedTokens: u.cachedTokens,
    // The spend cap sums an account's rows by user: without it this call
    // would be billed and never counted.
    userId,
    durationMs,
  })
}

/*
 * The conversation id, so the client can pin it after the first turn, AND THE
 * TURN ID, BEFORE THE TURN CAN FAIL.
 *
 * The footer's thumb needs a `ChatTurn` to write to, and it was reading the
 * id off `message.metadata`, which the SDK only emits on the `finish` part.
 * So a turn that errored, was stopped, or dropped mid-stream answered a
 * thumb press with "This turn was not recorded, so it cannot be rated" —
 * and those are precisely the turns worth rating. The id is minted before
 * the model runs (see `chatTurnId` above) and the error path writes a row
 * under it, so the header can carry it from the first byte.
 */
function withTurnHeaders(response: Response, conversationId: string, chatTurnId: string): Response {
  response.headers.set("x-conversation-id", conversationId)
  response.headers.set("x-chat-turn-id", chatTurnId)
  return response
}

/**
 * A verdict as a rail title: one sentence, no trailing stop, cut at a word
 * boundary inside `Conversation.title`'s 80 characters. Sentence case is the
 * verdict's own — "Food cost is 3.4 points over plan" is already how an
 * owner would name the thread.
 */
function verdictTitle(verdict: string | null): string | null {
  if (!verdict) return null
  let t = verdict.replace(/\s+/g, " ").replace(/[.!\s]+$/g, "").trim()
  if (!t) return null
  if (t.length > 72) {
    const cut = t.slice(0, 72)
    t = `${cut.slice(0, Math.max(cut.lastIndexOf(" "), 40))}…`
  }
  return t.charAt(0).toUpperCase() + t.slice(1)
}

function extractText(m: UIMessage): string {
  // Legacy clients sometimes send `content: string`; accept both shapes.
  const legacy = (m as unknown as { content?: unknown }).content
  if (typeof legacy === "string") return legacy

  const parts = (m as unknown as { parts?: Array<{ type: string; text?: string }> }).parts
  if (Array.isArray(parts)) {
    return parts
      .filter((p) => p.type === "text" && typeof p.text === "string")
      .map((p) => p.text as string)
      .join("\n")
      .trim()
  }
  return ""
}
