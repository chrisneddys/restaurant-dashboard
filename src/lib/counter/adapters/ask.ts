import { PAST_SHOWN } from "@/lib/counter/ask-past"
import {
  asOfFromOutput,
  pageFromOutput,
  formatToolParams,
  type ToolRead,
} from "@/lib/counter/tool-read"
import { cache } from "react"
import { chatPrisma } from "@/lib/chat/prisma-chat"
import { getConversation, searchConversations } from "@/lib/chat/conversation"
import { scopeFromSentence, type AskTurnScope } from "@/lib/counter/ask-context"
import {
  selectFiledReturn,
  selectLinks,
  selectPresentations,
  splitProvenance,
  type FiledReturn,
  type ShownPresentation,
} from "@/lib/chat/return"
import type { AnswerLink } from "@/lib/chat/links-for"
import { checkAnswerNumbers } from "@/lib/chat/verify-numbers"
import { classify, guardSection, type StreamedSections } from "@/lib/counter/adapters/types"
import { openFailures, readFailedReasons, type AskTurnMeta } from "@/lib/counter/ask-meta"
import type { SectionData } from "@/lib/counter/section-data"

/**
 * The Ask page's own adapter. Today it answers one question: what has this
 * account already asked?
 *
 * ## Why this exists now and did not before
 *
 * The Ask page shipped without the prototype's `.convs` rail, and said why in
 * its own words: *"there is no thread store behind it: a sidebar of
 * conversations would be four buttons that cannot restore anything."*
 *
 * That was true when it was written and is not true now — and nothing
 * announced the change, which is the point worth recording. `POST /api/chat`
 * has been calling `createConversation` and `appendMessage` on every single
 * Ask since it shipped. Checked against the live database while building this:
 * **39 conversations**, with model-generated titles, timestamps and turn
 * counts, none of which any surface has ever displayed. The rail was not
 * waiting on a backend. The backend was already there and writing.
 *
 * ## The shape
 *
 * A `SectionData`, not a bare array, so the rail gets `Section`'s six states
 * for free — an account that has asked nothing gets `Empty`, and a failed
 * read gets `Failed` naming the rail rather than an empty box that looks like
 * "you have no history".
 */

/** One row of the `.convs` rail. */
export interface AskConversation {
  id: string
  /**
   * The model's own title for the thread, or `null` before it has written one
   * — `setConversationTitle` runs after the first turn, so a conversation
   * asked seconds ago legitimately has none. The rail says "Untitled"; it does
   * NOT fall back to the first question, which would silently disagree with
   * the title that lands a moment later.
   */
  title: string | null
  /**
   * Turns ANSWERED — the rail's "· 2 turns".
   *
   * `answerCount`, not `messageCount`. A thread of one question and one answer
   * is two messages and ONE turn, and this rail printed the message count
   * under the word "turns" on both surfaces: measured against the live
   * database, 40 of 47 threads are exactly that shape, so almost every row in
   * the rail has been claiming twice the conversation it holds.
   */
  turns: number
  /** Last activity, which is what the rail orders and dates by. */
  updatedAt: Date
  /** The last answer's `Message.id` — what "Fork from the end" branches through. */
  lastAnswerId: string | null
  /** The last answer's first figure, for the caption's delta chip. */
  lastFigure: { value: string; delta: string | null; direction: "up" | "down" | null } | null
}

/** One restored turn: what was asked, what came back, what it read. */
export interface AskTurn {
  id: string
  role: "user" | "assistant"
  text: string
  /** Tool names, for the "Read" row. Empty on a user turn. */
  read: ToolRead[]
  /**
   * The question this answer answers, so a restored turn can be handed to the
   * same `AskAnswerBody` a live one is. Empty on a user turn, and on an answer
   * with no question before it — a thread whose opening message failed to
   * persist.
   */
  question: string
  /**
   * THE STRIP THIS ANSWER SHOWED WHEN IT WAS LIVE — verdict, figures, deltas,
   * follow-ups — recovered rather than reconstructed. Null on a user turn, and
   * on an answer the model wrote without filing a return.
   *
   * See `filedFrom`. This is not a guess and costs no model call.
   */
  filed: FiledReturn | null
  /**
   * The chart or table this answer drew, rebuilt from the same `ToolCall`
   * rows. `present` was built server-side and persisted with the result, so
   * re-opening a thread redraws the picture rather than re-deriving one — the
   * same argument `filed` makes, applied to the half of the answer that is
   * not text. Empty on a user turn and on any turn that drew nothing.
   */
  shown: ShownPresentation[]
  /** The page of every record this answer read, off the same rows. */
  links: AnswerLink[]
  /**
   * The store and window this turn was answered under, recovered from the
   * sentence stored at the head of its question.
   *
   * No column and no migration: `useAsk` has prepended `context.sentence` to
   * every question since Ask shipped and the route persists the whole string,
   * so the scope of every past turn is already on disk. `questionFrom` splits
   * it off to show the reader what they typed; `scopeFromSentence` reads the
   * half it discards.
   */
  scope: AskTurnScope | null
  /** When the row was written — the thread's day separators are cut on it. */
  at: Date
  /**
   * The turn's cost, seconds and `ChatTurn` id, joined from the table the
   * route wrote in `onFinish`. `null` on user rows, and on an answer whose
   * turn row was never written (a crash before `onFinish`, or a thread from
   * before the table). See `ask-meta.ts` — the live turn gets the same shape
   * off the message.
   */
  meta: AskTurnMeta | null
  /** Amounts the answer printed that its stored lookups do not contain — see `checkAnswerNumbers`. */
  unchecked: string[]
}

export interface AskThread {
  id: string
  title: string | null
  turns: AskTurn[]
}

export interface AskSections {
  conversations: SectionData<AskConversation[]>
  /**
   * The thread being read, when `?c=` names one. `null` — not a missing
   * section — when nothing is selected: the page is then answering a live
   * question and there is no history to draw.
   */
  thread: SectionData<AskThread | null>
}

/**
 * `cache()`d for the same reason every other Counter read is: the page and any
 * other caller in one request should ask once. See `@/lib/account-stores`.
 */
const loadConversations = cache(
  async (accountId: string, query: string): Promise<AskConversation[]> => {
    /*
     * `searchConversations` is the same call `GET /api/chat/conversations`
     * makes, so the rail and the API cannot disagree about what a conversation
     * is — and its `q` searches TITLES AND THE TEXT OF EVERY TURN, which is
     * the whole reason it was written that way:
     *
     *   > Titles are auto-generated, so a thread the owner remembers by a
     *   > number in the answer ("the one where produce came out at twelve
     *   > thousand") is unreachable by title alone.
     *
     * The rail passed `""` and nothing else ever called it with a query, so
     * that capability has been sitting unreached behind a list of forty-odd
     * auto-generated titles. A blank query still degrades to the plain listing
     * — one code path, searched or not.
     */
    const rows = await searchConversations(chatPrisma, accountId, query, PAST_SHOWN)
    return (
      rows
        /*
         * A QUESTION WITH NO ANSWER IS NOT A CONVERSATION.
         *
         * Six of the account's 47 threads hold one message and nothing else:
         * `POST /api/chat` writes the user's turn BEFORE it calls the model,
         * so a turn that fails leaves the question behind with no answer to
         * go with it. Those rows drew as "Untitled · 1 turn" and opened onto a
         * question the page could say nothing about.
         *
         * The cost, stated: a thread is invisible in the rail for the seconds
         * between the question being written and the answer landing. The rail
         * is server-rendered on navigation and the live turn is on screen
         * anyway, so the only reader who could notice is one watching their
         * own answer arrive — and they are watching the answer.
         */
        .filter((c) => c.answerCount > 0)
        .map((c) => ({
          id: c.id,
          title: c.title,
          turns: c.answerCount,
          updatedAt: c.updatedAt,
          lastAnswerId: c.lastAnswerId,
          lastFigure: c.lastFigure,
        }))
    )
  },
)

/**
 * THE FILED RETURN, RECOVERED FROM WHAT WAS ALREADY STORED.
 *
 * This adapter used to say, in its own words:
 *
 *   > `ChatMessage` persists the prose and the tool names; the `FiledReturn`
 *   > — the verdict and the figures the strip was built from — is not stored
 *   > anywhere.
 *
 * That was wrong, and wrong in the direction that costs the reader something:
 * `fileReturn` is a TOOL, every tool call is persisted with its arguments and
 * its result, and the result of `fileReturn` IS the `FiledReturn`. Counted in
 * the live database: 88 tool-call rows, **39 of them `fileReturn`** — one per
 * answered thread — each carrying the verdict, the figures with their deltas
 * and directions, and the follow-ups. The loader was reading those rows to
 * take `toolName` off them and discarding the rest.
 *
 * So re-opening your own thread showed prose with the numbers stripped out of
 * it, and a link sent to a manager was an answer with its figures missing.
 * Nothing is re-run and nothing is re-asked: the strip is the one that was
 * filed, read back.
 *
 * ONE PARSER, NOT TWO. `selectFiledReturn` already normalises this shape off a
 * live message part — it caps figures at three, drops a figure missing a value
 * or a label, and takes the LAST filing when the model corrected itself. A
 * stored row is handed to it as a settled part rather than parsed again here,
 * so a restored answer and a live one cannot disagree about what was filed.
 * `result` before `args`: `output` is what the live path reads, and `args` is
 * the fallback for a row written before the two were the same object.
 */
function filedFrom(
  calls: ReadonlyArray<{ toolName: string; args: unknown; result: unknown }>,
): FiledReturn | null {
  return selectFiledReturn(
    calls
      .filter((c) => c.toolName === "fileReturn")
      .map((c) => ({
        type: "tool-fileReturn",
        toolName: "fileReturn",
        state: "output-available",
        output: c.result ?? c.args,
      })),
  )
}

/**
 * The same, for the picture — and through the same selector the live stream
 * uses, for the same reason.
 *
 * `selectPresentations` is what decides which of the turn's tools to draw and
 * in what order; running that logic twice, once for a live turn and once here,
 * is how a thread comes to look different the second time it is opened. The
 * stored rows are handed to it as settled parts and it does the rest.
 *
 * A row written before `present` existed simply carries none, and the shape
 * check inside the selector drops it — an old thread renders exactly as it
 * always did rather than half-drawing something.
 */
function shownFromCalls(
  calls: ReadonlyArray<{ toolName: string; args: unknown; result: unknown }>,
  filed: FiledReturn | null,
): ShownPresentation[] {
  return selectPresentations(
    calls.map((c) => ({
      type: `tool-${c.toolName}`,
      toolName: c.toolName,
      state: "output-available",
      input: c.args,
      output: c.result,
    })),
    filed?.show ?? [],
  )
}

const linksFromCalls = (calls: ReadonlyArray<{ toolName: string; result: unknown }>): AnswerLink[] =>
  selectLinks(calls.map((c) => ({ type: `tool-${c.toolName}`, toolName: c.toolName, state: "output-available", output: c.result })))

/**
 * The answer check, over the stored rows — the same `checkAnswerNumbers` a
 * live turn runs on its stream, so a thread reopened tomorrow flags exactly
 * what it flagged today.
 */
function uncheckedFromCalls(
  calls: ReadonlyArray<{ toolName: string; args: unknown; result: unknown }>,
  filed: FiledReturn | null,
  text: string,
): string[] {
  const parts = calls.map((c) => ({
    type: `tool-${c.toolName}`,
    toolName: c.toolName,
    state: "output-available",
    output: c.result,
  }))
  return checkAnswerNumbers(parts, filed, splitProvenance(text).body).unchecked
}

/**
 * A stored thread, rendered read-only.
 *
 * It now carries everything a live turn does — the question, the prose, the
 * sources AND the filed strip — so both surfaces render a restored turn
 * through the same `AskAnswerBody` as a fresh one. A second renderer for
 * "an answer you are reading again" is how two views of one answer come to
 * disagree about it.
 */
const loadThread = cache(
  async (accountId: string, conversationId: string): Promise<AskThread | null> => {
    const detail = await getConversation(chatPrisma, accountId, conversationId)

    /*
     * THE TURN ROWS, JOINED BY THE QUESTION THEY ANSWERED.
     *
     * `ChatTurn` has no foreign key to `Message` — it was written as an audit
     * log, one row per request, beside the transcript rather than inside it.
     * The two agree on one thing: the user text the request carried
     * (`userMessage` is `Message.content` of the user row, truncated to 4KB).
     * So each answer is matched to the first unclaimed turn row whose
     * `userMessage` is its question's stored content. Order alone would
     * misalign the moment one request errored — that path writes a turn row
     * and no assistant message.
     */
    const turnRows = await chatPrisma.chatTurn.findMany({
      where: { conversationId },
      orderBy: { occurredAt: "asc" },
      select: {
        id: true,
        userMessage: true,
        feedback: true,
        // A turn served from the answer cache stored `finishReason: "cached"`,
        // so a reopened thread says the same thing the live footer said
        // rather than quietly presenting it as a model answer.
        finishReason: true,
        // `{ toolName: message }` for every tool that errored — the sources a
        // reopened partial answer still has to name.
        toolErrors: true,
        toolsUsed: true,
        aiUsageEvent: { select: { estimatedCostUsd: true, durationMs: true } },
      },
    })
    const claimed = new Set<string>()
    const metaFor = (storedQuestion: string): AskTurnMeta | null => {
      const key = storedQuestion.slice(0, 4000)
      const row = turnRows.find((r) => !claimed.has(r.id) && r.userMessage === key)
      if (!row) return null
      claimed.add(row.id)
      // Rows from before 2026-12-22 also kept misses the turn recovered from.
      const failures = openFailures(readFailedReasons(row.toolErrors), { ever: row.toolsUsed ?? [] })
      return {
        chatTurnId: row.id,
        costUsd: row.aiUsageEvent ? Number(row.aiUsageEvent.estimatedCostUsd) : null,
        durationMs: row.aiUsageEvent?.durationMs ?? null,
        feedback: row.feedback,
        cached: row.finishReason === "cached",
        // `ChatTurn` keeps no stamp for the run a cached turn replayed; the
        // live footer had it from the stream, a reopened one says "earlier".
        cachedAt: null,
        failed: Object.keys(failures),
        // The same row carries WHY each one failed, and the reopened answer
        // should say it for the same reason the live one does.
        failedReasons: failures,
      }
    }

    return {
      id: detail.id,
      title: detail.title,
      turns: detail.messages
        // Only the two roles a reader recognises. A `system` or `tool` row is
        // plumbing and has never been shown on any surface.
        .filter((m) => m.role === "user" || m.role === "assistant")
        .map((m, i, rows) => {
          const isUser = m.role === "user"
          // The question an answer answers is the user row before it. Walked
          // backwards rather than assumed to be `i - 1`, so a thread with two
          // answers in a row (a retry that persisted twice) still attributes
          // each of them to a question the reader actually asked.
          let question = ""
          let stored = ""
          if (!isUser) {
            for (let j = i - 1; j >= 0; j--) {
              if (rows[j].role === "user") {
                stored = rows[j].content
                question = questionFrom(stored)
                break
              }
            }
          }
          const filed = isUser ? null : filedFrom(m.toolCalls)
          // From the QUESTION's stored row, not the answer's: the sentence
          // travelled in front of the question, which is the row `stored`
          // holds. `scopeFromSentence` reads only its first line.
          const scope = isUser ? null : scopeFromSentence(stored.split("\n")[0] ?? "")
          return {
            id: m.id,
            role: isUser ? ("user" as const) : ("assistant" as const),
            text: isUser ? questionFrom(m.content) : m.content,
            question,
            filed,
            shown: isUser ? [] : shownFromCalls(m.toolCalls, filed),
            links: isUser ? [] : linksFromCalls(m.toolCalls),
            scope,
            read: m.toolCalls
              // `fileReturn` reads nothing — the same exclusion the live "Read"
              // row makes in `toolReadsFrom`, so a restored turn and a fresh one
              // name the same sources.
              .filter((t) => t.toolName !== "fileReturn")
              // `args` and `result` were always persisted on `ToolCall`; only
              // the tool's name was ever read back. The parameters and the
              // freshness stamp come off the same rows, so a restored Read row
              // says exactly what the live one said.
              .map((t) => ({
                tool: t.toolName,
                params: formatToolParams(t.args),
                asOf: asOfFromOutput(t.result),
                ...pageFromOutput(t.result),
              })),
            at: m.createdAt,
            meta: isUser ? null : metaFor(stored),
            unchecked: isUser ? [] : uncheckedFromCalls(m.toolCalls, filed, m.content),
          }
        }),
    }
  },
)
/**
 * The question as the reader TYPED it, recovered from what was stored.
 *
 * `useAsk` sends `${context.sentence}.\n${question}` on the wire — "Answering
 * about Overview · All stores · Yesterday." in front of the words the reader
 * actually wrote — and `POST /api/chat` persists that whole string. The live
 * surface never shows the prefix back (its own note: "that plumbing is never
 * shown back to the reader"), and a restored turn must not either, or reading
 * your own history looks like the app talking to itself.
 *
 * Split on the FIRST newline only. The prefix is one sentence and contains
 * none; a question may well contain several, and taking the last line would
 * quietly truncate any question the reader wrapped.
 *
 * A stored message with no newline predates the scope sentence, or came from
 * another surface — it is already the bare question and is returned untouched.
 */
function questionFrom(stored: string): string {
  const nl = stored.indexOf("\n")
  if (nl === -1) return stored
  const rest = stored.slice(nl + 1).trim()
  // An empty tail would mean the prefix WAS the message; showing nothing is
  // worse than showing the raw string.
  return rest.length > 0 ? rest : stored
}

export function getAskSectionPromises(input: {
  accountId: string
  /** From `?c=` — the thread the reader opened, if any. */
  conversationId?: string | null
  /**
   * From `?cq=` — what the reader is looking for in the rail. Searched against
   * titles AND turn text; blank is the plain listing.
   */
  query?: string | null
}): StreamedSections<AskSections> {
  return {
    conversations: guardSection(
      classify(() => loadConversations(input.accountId, (input.query ?? "").trim()), {
        retryAction: "retryConversations",
        // No `isEmpty`: an empty list is drawn by the rail itself, which says
        // "Nothing asked yet." (or "Nothing you asked matches that." for a
        // search). The shared `no_match` copy told the reader to widen a date
        // range and filters that Ask does not have (#425). "Pick up where you
        // left off" draws nothing for an empty list on its own.
      }),
      "retryConversations",
    ),
    thread: guardSection(
      classify(
        () =>
          input.conversationId
            ? loadThread(input.accountId, input.conversationId)
            : Promise.resolve(null),
        {
          retryAction: "retryThread",
          // A thread with no readable turns is empty; NOTHING SELECTED is not.
          // `null` is a real answer — "you are not reading a thread" — and
          // classifying it as empty would put an empty state over a live
          // question the reader is waiting on.
          isEmpty: (t) => t !== null && t.turns.length === 0,
          emptyReason: "no_match",
        },
      ),
      "retryThread",
    ),
  }
}
