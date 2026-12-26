import type { Prisma, PrismaClient } from "@/generated/prisma/client"
import { answerAsText } from "./return"
import { carryCheck, filedFrom, uncheckedFromCalls } from "./stored-answer"

/**
 * Conversation persistence layer for the chat. Every read and write is
 * owner-scoped: the route handler resolves `ownerId` from the session, and
 * these helpers throw `ConversationAccessError` when a conversation
 * doesn't exist or isn't owned by the caller. Never trust an id from the
 * client without going through `getConversation`.
 */

export class ConversationAccessError extends Error {
  readonly code: "NOT_FOUND" | "NOT_OWNED"
  constructor(code: "NOT_FOUND" | "NOT_OWNED", message: string) {
    super(message)
    this.code = code
  }
}

interface ToolCallRecord {
  toolName: string
  args: unknown
  result: unknown
  durationMs: number
}

interface AppendMessageInput {
  conversationId: string
  role: "user" | "assistant" | "tool"
  content: string
  toolCalls?: ToolCallRecord[]
}

interface ConversationFigure {
  value: string
  delta: string | null
  direction: "up" | "down" | null
}

/** `fileReturn`'s stored input, read back leniently — it is JSON off a row. */
function figureFromReturn(result: unknown): ConversationFigure | null {
  if (!result || typeof result !== "object") return null
  const figures = (result as { figures?: unknown }).figures
  if (!Array.isArray(figures) || figures.length === 0) return null
  const f = figures[0] as { value?: unknown; delta?: unknown; direction?: unknown }
  if (typeof f.value !== "string") return null
  return {
    value: f.value,
    delta: typeof f.delta === "string" ? f.delta : null,
    direction: f.direction === "up" || f.direction === "down" ? f.direction : null,
  }
}

interface ConversationSummary {
  id: string
  title: string | null
  createdAt: Date
  updatedAt: Date
  messageCount: number
  /**
   * Assistant messages — i.e. TURNS ANSWERED, which is not `messageCount`.
   *
   * A thread of one question and one answer holds two messages and is one
   * turn. The Counter Ask rail was printing `messageCount` under the word
   * "turns" and so said "2 turns" for every single-exchange thread — which,
   * measured against the live database, was 40 of 47 of them.
   *
   * It also separates a thread from a thread-shaped hole: six of those 47 hold
   * a question and NO answer, because the turn failed before one was written.
   * `answerCount === 0` is how a surface tells the two apart without a second
   * query.
   */
  answerCount: number
  /**
   * The newest assistant message, for "Fork from the end": `forkConversation`
   * branches THROUGH a message id, and the rail has no other way to name the
   * last one without loading the thread it is about to fork.
   */
  lastAnswerId: string | null
  /**
   * The first figure the LAST answer filed — the number that made its verdict
   * a verdict — for the rail's delta chip. Null when the last answer filed
   * nothing (a refusal, an older thread from before `fileReturn`).
   */
  lastFigure: ConversationFigure | null
}

interface ConversationDetail extends ConversationSummary {
  messages: Array<{
    id: string
    role: string
    content: string
    createdAt: Date
    toolCalls: Array<{
      id: string
      toolName: string
      args: Prisma.JsonValue
      result: Prisma.JsonValue
      durationMs: number
    }>
  }>
}

/**
 * The one rule about what a conversation may be called.
 *
 * Here rather than in the PATCH route because two doors now write a title —
 * that route (the editorial chat drawer's rename) and `renameAskThread` (the
 * Counter Ask rail's) — and a bound that lives in one of them is a bound the
 * other is free to disagree with. Returns the trimmed title, or `null` when it
 * is not one.
 *
 * 80 characters is the rail's own limit: `.cv b` wraps, and a title longer
 * than about two lines pushes the thread's date and turn count out of view.
 */
export const MAX_CONVERSATION_TITLE = 80

export function normalizeConversationTitle(raw: unknown): string | null {
  if (typeof raw !== "string") return null
  const title = raw.trim()
  if (title.length < 1 || title.length > MAX_CONVERSATION_TITLE) return null
  return title
}

export async function createConversation(
  prisma: PrismaClient,
  ownerId: string,
  accountId: string,
): Promise<{ id: string }> {
  if (!ownerId) {
    throw new ConversationAccessError("NOT_OWNED", "missing ownerId")
  }
  const c = await prisma.conversation.create({
    data: { ownerId, accountId },
    select: { id: true },
  })
  return c
}

/**
 * Copies a thread up to and including one turn into a fresh conversation, so
 * the owner can take a different direction from a given answer without losing
 * the thread they already have.
 *
 * Everything after the chosen turn is dropped — that is the branch. The data
 * lookups are deliberately NOT copied: they are provenance for a call that
 * happened in the source thread at a particular moment, and re-attributing
 * them to a conversation where that call never ran would make the branch's
 * history claim something untrue.
 *
 * The filed return IS copied. It is not a lookup but half of the answer: the
 * verdict and the big figures live only there (the text is the paragraph
 * under them), for the reader and for `getRecentHistory` alike. It carries
 * what the original's own number check found, since the copy has no lookups
 * to be checked against.
 */
export async function forkConversation(
  prisma: PrismaClient,
  ownerId: string,
  accountId: string,
  conversationId: string,
  throughMessageId: string,
): Promise<{ id: string }> {
  // Enforces the account boundary and throws NOT_FOUND / NOT_OWNED.
  const source = await getConversation(prisma, accountId, conversationId)

  const cut = source.messages.findIndex((m) => m.id === throughMessageId)
  if (cut === -1) {
    throw new ConversationAccessError(
      "NOT_FOUND",
      "message not in this conversation",
    )
  }

  const branch = await createConversation(prisma, ownerId, accountId)

  // Sequential on purpose: Message rows order by createdAt, and firing the
  // creates in parallel would let them land out of order within the same
  // millisecond, scrambling the branch's history.
  for (const m of source.messages.slice(0, cut + 1)) {
    const filed = m.toolCalls.filter((t) => t.toolName === "fileReturn")
    const unchecked = filed.length > 0 ? uncheckedFromCalls(m.toolCalls, filedFrom(m.toolCalls), m.content) : []
    await prisma.message.create({
      data: {
        conversationId: branch.id,
        role: m.role,
        content: m.content,
        ...(filed.length > 0
          ? {
              toolCalls: {
                create: filed.map((t) => ({
                  toolName: t.toolName,
                  args: t.args as Prisma.InputJsonValue,
                  result: carryCheck(t.result ?? t.args, unchecked) as Prisma.InputJsonValue,
                  durationMs: t.durationMs,
                })),
              },
            }
          : {}),
      },
      select: { id: true },
    })
  }

  if (source.title) {
    await setConversationTitle(prisma, branch.id, `${source.title} (branch)`)
  }

  return branch
}

/**
 * Searches conversations on the caller's account by title AND by the text of
 * any turn inside them, newest-updated first.
 *
 * Searching turn content is the whole point. Titles are auto-generated, so a
 * thread the owner remembers by a number in the answer ("the one where produce
 * came out at twelve thousand") is unreachable by title alone — the failure
 * every ChatGPT write-up names once a user passes a few dozen threads. A blank
 * query degrades to a plain listing so the rail can use one code path.
 */
export async function searchConversations(
  prisma: PrismaClient,
  accountId: string,
  query: string,
  limit = 50,
): Promise<ConversationSummary[]> {
  const q = query.trim()
  const rows = await prisma.conversation.findMany({
    where: {
      accountId,
      ...(q
        ? {
            OR: [
              { title: { contains: q, mode: "insensitive" as const } },
              {
                messages: {
                  some: { content: { contains: q, mode: "insensitive" as const } },
                },
              },
            ],
          }
        : {}),
    },
    orderBy: { updatedAt: "desc" },
    take: limit,
    select: {
      id: true,
      title: true,
      createdAt: true,
      updatedAt: true,
      _count: { select: { messages: true } },
      /*
       * The ANSWERS, as ids only, in the same round trip.
       *
       * Prisma's filtered relation count is keyed by the relation's own name,
       * so one `_count` cannot ask for "all messages" and "assistant messages"
       * at once — and a second `groupBy` would be a second query for a number
       * this one can carry. Ids are the smallest column that can be counted,
       * so nothing of an answer's text is loaded to find out that it exists.
       *
       * A thread with no assistant row comes back with an empty array, which
       * is the answer and not a gap: those are the threads whose turn failed
       * before an answer was written.
       */
      messages: {
        where: { role: "assistant" },
        select: {
          id: true,
          // The filed return, for the rail's delta chip. One small JSON row
          // per answer; `fileReturn` echoes its input, so `result` is it.
          toolCalls: {
            where: { toolName: "fileReturn" },
            orderBy: { createdAt: "desc" },
            take: 1,
            select: { result: true },
          },
        },
        orderBy: { createdAt: "asc" },
      },
    },
  })
  return rows.map((r) => {
    const last = r.messages.length > 0 ? r.messages[r.messages.length - 1] : null
    return {
      id: r.id,
      title: r.title,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      messageCount: r._count.messages,
      answerCount: r.messages.length,
      lastAnswerId: last?.id ?? null,
      lastFigure: figureFromReturn(last?.toolCalls?.[0]?.result ?? null),
    }
  })
}

/** Loads one conversation with all messages + tool calls. Throws if the
 * conversation isn't on `accountId`. */
export async function getConversation(
  prisma: PrismaClient,
  accountId: string,
  conversationId: string,
): Promise<ConversationDetail> {
  const c = await prisma.conversation.findUnique({
    where: { id: conversationId },
    select: {
      id: true,
      accountId: true,
      title: true,
      createdAt: true,
      updatedAt: true,
      _count: { select: { messages: true } },
      messages: {
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          role: true,
          content: true,
          createdAt: true,
          toolCalls: {
            select: {
              id: true,
              toolName: true,
              args: true,
              result: true,
              durationMs: true,
            },
          },
        },
      },
    },
  })
  if (!c) {
    throw new ConversationAccessError("NOT_FOUND", "conversation not found")
  }
  if (c.accountId !== accountId) {
    throw new ConversationAccessError(
      "NOT_OWNED",
      "conversation not on this account",
    )
  }
  return {
    id: c.id,
    title: c.title,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
    messageCount: c._count.messages,
    // Counted from the rows already loaded — a detail read has every message
    // in hand, so it needs no second query to say how many are answers.
    answerCount: c.messages.filter((m) => m.role === "assistant").length,
    lastAnswerId:
      [...c.messages].reverse().find((m) => m.role === "assistant")?.id ?? null,
    lastFigure: figureFromReturn(
      [...c.messages]
        .reverse()
        .find((m) => m.role === "assistant")
        ?.toolCalls.find((t) => t.toolName === "fileReturn")?.result ?? null,
    ),
    messages: c.messages,
  }
}

/**
 * The last `limit` user/assistant turns of a thread with non-blank text,
 * oldest first: exactly what `/api/chat` replays to the model, and nothing
 * else. `getConversation` loads every message with every tool call's args and
 * result, which the replay then threw away but for the last 20 texts.
 *
 * Same account check and the same errors as `getConversation`. Reads newest
 * first on `[conversationId, createdAt]` and stops at `limit` kept rows. A
 * row whose text is only whitespace is dropped after the read (Prisma has no
 * trim filter), so a short batch is topped up until `limit` rows are kept or
 * the thread runs out, which is the same set `filter(...).slice(-limit)` gave.
 *
 * AN ANSWER IS REPLAYED WHOLE: verdict, figures and paragraph. The row's text
 * is the paragraph only — the verdict and the big figures live on its filed
 * return, drawn above it — so a follow-up ("and the week before?") used to
 * reach the model without the figure it was about. Only the filed return's
 * `args` are read (one small JSON per answer, in the same query), never the
 * other tool calls' results; see `answerAsText`.
 */
export async function getRecentHistory(
  prisma: PrismaClient,
  accountId: string,
  conversationId: string,
  limit: number,
): Promise<Array<{ role: string; content: string }>> {
  const c = await prisma.conversation.findUnique({
    where: { id: conversationId },
    select: { accountId: true },
  })
  if (!c) {
    throw new ConversationAccessError("NOT_FOUND", "conversation not found")
  }
  if (c.accountId !== accountId) {
    throw new ConversationAccessError("NOT_OWNED", "conversation not on this account")
  }

  const kept: Array<{ role: string; content: string }> = []
  let skip = 0
  while (kept.length < limit) {
    const want = limit - kept.length
    const batch = await prisma.message.findMany({
      where: { conversationId, role: { in: ["user", "assistant"] }, content: { not: "" } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip,
      take: want,
      select: {
        role: true,
        content: true,
        toolCalls: { where: { toolName: "fileReturn" }, select: { args: true }, take: 1 },
      },
    })
    for (const m of batch) {
      if (!m.content.trim()) continue
      const filed = m.role === "assistant" ? m.toolCalls?.[0]?.args : undefined
      kept.push({ role: m.role, content: filed ? answerAsText(filed, m.content) : m.content })
    }
    if (batch.length < want) break
    skip += batch.length
  }
  return kept.reverse()
}

/** Lightweight ownership check for hot paths that only need to confirm the
 * conversation exists on the caller's account. Loading messages here adds
 * avoidable latency before /api/chat can start streaming. */
export async function assertConversationAccess(
  prisma: PrismaClient,
  accountId: string,
  conversationId: string,
): Promise<void> {
  const c = await prisma.conversation.findUnique({
    where: { id: conversationId },
    select: { accountId: true },
  })
  if (!c) {
    throw new ConversationAccessError("NOT_FOUND", "conversation not found")
  }
  if (c.accountId !== accountId) {
    throw new ConversationAccessError(
      "NOT_OWNED",
      "conversation not on this account",
    )
  }
}

/** Append one message to a conversation. Caller must have already verified
 * ownership via `getConversation` or `assertConversationAccess`. Does not
 * bump conversation.updatedAt — Prisma's `@updatedAt` does that automatically
 * when we touch the row, so we re-save the title (or a sentinel) to trigger
 * it. */
export async function appendMessage(
  prisma: PrismaClient,
  input: AppendMessageInput,
): Promise<{ id: string }> {
  const message = await prisma.message.create({
    data: {
      conversationId: input.conversationId,
      role: input.role,
      content: input.content,
      toolCalls: input.toolCalls?.length
        ? {
            create: input.toolCalls.map((tc) => ({
              toolName: tc.toolName,
              args: tc.args as Prisma.InputJsonValue,
              result: tc.result as Prisma.InputJsonValue,
              durationMs: tc.durationMs,
            })),
          }
        : undefined,
    },
    select: { id: true },
  })

  // Touch the conversation so updatedAt advances and the rail re-orders.
  await prisma.conversation.update({
    where: { id: input.conversationId },
    data: { updatedAt: new Date() },
    select: { id: true },
  })

  return message
}

/** Sets the conversation title. Used after the first assistant turn to
 * generate a short label for the rail. Caller must verify ownership. */
export async function setConversationTitle(
  prisma: PrismaClient,
  conversationId: string,
  title: string,
): Promise<void> {
  await prisma.conversation.update({
    where: { id: conversationId },
    data: { title },
    select: { id: true },
  })
}

/** Deletes a conversation. Cascades to messages + tool calls. Owner check
 * happens via `getConversation` upstream. */
export async function deleteConversation(
  prisma: PrismaClient,
  accountId: string,
  conversationId: string,
): Promise<void> {
  await getConversation(prisma, accountId, conversationId)
  await prisma.conversation.delete({ where: { id: conversationId } })
}

/** Deletes every conversation on the caller's account. Cascades to messages
 * and tool calls through the Conversation -> Message -> ToolCall relations. */
export async function deleteAllConversations(
  prisma: PrismaClient,
  accountId: string,
): Promise<number> {
  const result = await prisma.conversation.deleteMany({
    where: { accountId },
  })
  return result.count
}
