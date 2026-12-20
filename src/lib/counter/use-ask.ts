"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useChat } from "@ai-sdk/react"
import { DefaultChatTransport } from "ai"
import { returnForm, selectFiledReturn } from "@/lib/chat/return"
import { checkAnswerNumbers } from "@/lib/chat/verify-numbers"
import type { AskContext, AskEffort, AskRequestScope, AskTurnScope } from "./ask-context"

/** Per-turn choices the dock makes: how hard to think, and whether to skip the cache. */
export interface AskTurnOptions {
  effort?: AskEffort
  fresh?: boolean
}
import {
  askSteps,
  proseFrom,
  shownFrom,
  toolReadsFrom,
  type AskState,
  type AskTurnView,
} from "./ask-state"
import type { ReturnPart } from "@/lib/chat/return"
import { readAskTurnMeta } from "./ask-meta"

/**
 * The one thing in the Ask surface that talks to the model.
 *
 * ISOLATED HERE ON PURPOSE. This module is the only place `@ai-sdk/react` and
 * `ai` enter the client bundle, and exactly one component imports it:
 * `components/counter/ask/ask-mount.tsx`, which `AppShell` loads through
 * `next/dynamic`. That chain is what keeps the SDK out of the initial
 * JavaScript of all 42 Counter routes — see `ask-state.ts` for what went wrong
 * when the pure half lived here too.
 *
 * Anything that only needs to READ an `AskState` imports `./ask-state`.
 *
 * ---------------------------------------------------------------------------
 * IT HOLDS A CONVERSATION NOW, AND THE MEASUREMENT THAT SAYS WHY
 * ---------------------------------------------------------------------------
 *
 * `POST /api/chat` has taken a `conversationId` since it was written, and this
 * hook never sent one: `ask()` cleared the message list before every send, so
 * each question opened a fresh thread and the model was handed no history.
 *
 * That is measurable in the live database rather than a matter of taste. Of 47
 * stored conversations, **40 hold exactly two messages** — one question and
 * one answer — six hold one (a turn that failed before the answer was
 * written), and exactly ONE holds nine. That ninth is not from here; it is
 * from `/m/chat`, the pre-Counter surface, which has always sent the id.
 *
 * So the Ask page drew a rail titled "Conversations" in which every row was a
 * single question, and the model's own follow-up chips — "Which day was
 * weakest?" — were asked COLD, with no idea which week "weakest" referred to.
 * The follow-up is the whole reason to have a chat instead of a report.
 *
 * `follow()` is the fix, and it is a second method rather than a change to
 * `ask()` because the ⌘K palette answers exactly one question (K-R4) and must
 * keep doing so. `ask()` starts a thread; `follow()` adds a turn to it.
 *
 * ---------------------------------------------------------------------------
 * ONLY THE NEW TURN GOES UP THE WIRE
 * ---------------------------------------------------------------------------
 *
 * `prepareSendMessagesRequest` sends `messages.slice(-1)` and the conversation
 * id. The route reads that one-message shape as "you already have the rest"
 * and replays the stored thread itself. The alternative — posting the whole
 * accumulated list — would make the client the authority on what was said,
 * which it is not: the reader can land on `?c=` from the rail with a thread on
 * screen that this hook never saw.
 */
export function useAsk(
  /**
   * The thread this surface is standing in, from `?c=`, or null for a fresh
   * one. Changing it (opening another thread from the rail) drops the live
   * turns — they belong to the thread being left.
   */
  initialConversationId: string | null = null,
): {
  /** Every turn asked in THIS session, oldest first. */
  turns: AskTurnView[]
  /** The most recent turn's state — the palette's whole surface, and the page's headline. */
  state: AskState
  /** The thread these turns belong to, once the route has named it. */
  conversationId: string | null
  /** Start a thread: clears what is on screen and asks with no history. */
  ask: (question: string, context: AskContext, opts?: AskTurnOptions) => void
  /** Add a turn to the thread on screen. */
  follow: (question: string, context: AskContext, opts?: AskTurnOptions) => void
  /** Cut the turn in flight. What streamed is kept, as a `stopped` state. */
  stop: () => void
  /** When the turn in flight was sent, for the seconds the footer counts. */
  askedAt: number | null
  /**
   * The newest turn's `ChatTurn` id, read off the response header.
   *
   * The footer prefers the id on the message metadata — that one certainly
   * belongs to the turn it is under. This is the fallback, and the only id a
   * turn that FAILED or was STOPPED ever has, because metadata rides the
   * `finish` part and those turns never reach it. Rating the answers that went
   * wrong was impossible until this existed.
   */
  lastTurnId: string | null
  reset: () => void
} {
  /*
   * The questions as TYPED, in order. The messages on the wire carry the scope
   * sentence in front of them and the surface must never show the reader that
   * plumbing back, so the typed text is kept here rather than parsed back out
   * of what was sent.
   */
  const [questions, setQuestions] = useState<string[]>([])
  /*
   * The store and window each of those questions was asked under, in step
   * with it.
   *
   * Kept per turn rather than read from the context at render, because the
   * whole point of the row it feeds is that the two can DIVERGE: the reader
   * moves the date control, the header and the composer both follow it, and
   * the answer already on screen is still about the window it was asked in.
   * Reading the live context there would make an answer claim a scope it was
   * never computed under, which is note 43's defect with the sign flipped.
   */
  const [scopes, setScopes] = useState<AskTurnScope[]>([])
  /*
   * Which turns the reader stopped, by index. The SDK reports an aborted
   * stream as `ready` with a partial message — indistinguishable from an
   * answer that simply had nothing to file — so the fact that Stop was
   * pressed is kept here, where it happened.
   */
  const stoppedRef = useRef<Set<number>>(new Set())
  const [askedAt, setAskedAt] = useState<number | null>(null)

  const [conversationId, setConversationId] = useState<string | null>(initialConversationId)
  /*
   * A new address is this hook's thread from the render it arrives in. Left to
   * the effect below, one render reported the OLD thread under the NEW address,
   * and the page read that as "the route named a thread" and wrote the old id
   * back: the two swapped without end.
   */
  const [address, setAddress] = useState(initialConversationId)
  if (address !== initialConversationId) {
    setAddress(initialConversationId)
    setConversationId(initialConversationId)
  }
  /*
   * THE REF IS THE AUTHORITY, and it is deliberately NOT mirrored from state
   * on every render. The transport is built once and reads the id at send
   * time, so it needs a ref; but the id most often arrives inside a `fetch`
   * callback, which sets the ref and defers the `setState` a tick. A
   * render-time `ref.current = conversationId` in between would put the STALE
   * value back, and a follow-up sent in that window would open a second
   * thread. Every place that changes the id writes both, in that order.
   */
  const conversationIdRef = useRef<string | null>(initialConversationId)

  /*
   * The scope of the question currently being sent, for the same reason the
   * conversation id needs a ref: `prepareSendMessagesRequest` is built once
   * and is handed only the messages, but the route has to know which page the
   * question came from to decide which tool schemas the turn carries.
   *
   * The sentence has always travelled — prepended to the question as prose.
   * This sends the same resolution as DATA, so something can act on it.
   * Written in `send`, one line before `sendMessage`, so it is never a
   * previous question's page.
   */
  const askScopeRef = useRef<AskRequestScope | null>(null)

  /**
   * The `ChatTurn` id of the turn currently in flight, read off the response
   * header rather than waited for on `finish`. See the `fetch` wrapper.
   */
  const lastTurnIdRef = useRef<string | null>(null)

  const transport = useMemo(
    () =>
      new DefaultChatTransport({
        api: "/api/chat",
        prepareSendMessagesRequest: ({ messages }) => ({
          body: {
            // The new turn only — see the docblock.
            messages: messages.slice(-1),
            conversationId: conversationIdRef.current,
            askScope: askScopeRef.current,
          },
        }),
        fetch: (input, init) => {
          // The thread this turn was sent in. If the reader is in another by
          // the time it answers, the answer names a thread they have left.
          const sentIn = conversationIdRef.current
          return fetch(input as RequestInfo, init).then((res) => {
            /*
             * THE TURN'S ID, OFF THE HEADER, BEFORE ANYTHING CAN GO WRONG.
             *
             * The footer used to learn it from `message.metadata`, which the
             * SDK emits only on `finish` — so an errored or stopped turn had
             * no id and could not be rated, which is backwards: those are the
             * turns worth rating. The route mints the id before the model
             * runs and writes a `ChatTurn` row on the error path too, so
             * reading it here makes every turn rateable.
             */
            const turnId = res.headers.get("x-chat-turn-id")
            if (turnId) lastTurnIdRef.current = turnId
            if (conversationIdRef.current !== sentIn) return res

            /*
             * A thread that is gone — deleted, or on another account.
             * Dropping the id here means the NEXT send takes the route's
             * create branch and starts a fresh thread, rather than 404ing
             * forever against an id the reader cannot see or clear.
             *
             * 403 is NOT that. `/api/chat` answers 403 for a role without
             * owner access, and neither Ask page gates on the role, so a
             * manager reaching the composer used to have their perfectly good
             * thread id thrown away on every send — orphaning another thread
             * each time against a refusal that was never about the thread.
             */
            if (res.status === 404) {
              conversationIdRef.current = null
              setTimeout(() => {
                if (conversationIdRef.current === null) setConversationId(null)
              }, 0)
              return res
            }
            if (res.status === 403) return res
            const id = res.headers.get("x-conversation-id")
            if (id && id !== conversationIdRef.current) {
              conversationIdRef.current = id
              // Next tick: this runs inside the fetch that a render started,
              // and setting state during it would be a render-phase update.
              setTimeout(() => {
                if (conversationIdRef.current === id) setConversationId(id)
              }, 0)
            }
            return res
          })
        },
      }),
    [],
  )

  const { messages, sendMessage, setMessages, status, error, stop: stopStream } =
    useChat({ transport })

  /*
   * A DIFFERENT THREAD ARRIVED IN THE URL.
   *
   * Only when it disagrees with the id this hook is already holding: the
   * common case is the page writing `?c=` from the id we just captured, and
   * treating that as a thread switch would wipe the answer that produced it.
   */
  useEffect(() => {
    if (initialConversationId === conversationIdRef.current) return
    conversationIdRef.current = initialConversationId
    setQuestions([])
    setScopes([])
    setMessages([])
  }, [initialConversationId, setMessages])

  const send = useCallback(
    (raw: string, context: AskContext, fresh: boolean, opts?: AskTurnOptions) => {
      const trimmed = raw.trim()
      if (!trimmed) return
      if (fresh) {
        // Synchronous on the SDK's own store, so the send below starts from an
        // empty list rather than appending to the previous question's turn.
        setMessages([])
        conversationIdRef.current = null
        setConversationId(null)
        setQuestions([trimmed])
        setScopes([{ store: context.store, range: context.range }])
        stoppedRef.current = new Set()
      } else {
        setQuestions((q) => [...q, trimmed])
        setScopes((s) => [...s, { store: context.store, range: context.range }])
      }
      setAskedAt(Date.now())
      askScopeRef.current = {
        pageId: context.pageId,
        ...(opts?.effort ? { effort: opts.effort } : {}),
        ...(opts?.fresh ? { fresh: true } : {}),
      }
      void sendMessage({ text: `${context.sentence}.\n${trimmed}` })
    },
    [sendMessage, setMessages],
  )

  const ask = useCallback(
    (raw: string, context: AskContext, opts?: AskTurnOptions) => send(raw, context, true, opts),
    [send],
  )
  const follow = useCallback(
    (raw: string, context: AskContext, opts?: AskTurnOptions) => send(raw, context, false, opts),
    [send],
  )

  const reset = useCallback(() => {
    setQuestions([])
    setScopes([])
    setMessages([])
    conversationIdRef.current = null
    setConversationId(null)
    stoppedRef.current = new Set()
    setAskedAt(null)
  }, [setMessages])

  const stop = useCallback(() => {
    if (status !== "submitted" && status !== "streaming") return
    stoppedRef.current.add(questions.length - 1)
    void stopStream()
  }, [status, stopStream, questions.length])

  const turns = useMemo<AskTurnView[]>(() => {
    /*
     * The nth assistant message answers the nth question. `useChat` appends
     * one assistant message per turn and parts accumulate onto it, so this
     * pairing holds while a turn is still streaming — which is the point: the
     * turn in flight is the one being watched.
     */
    const answers = messages.filter((m) => m.role === "assistant")

    return questions.map((question, i) => {
      const last = i === questions.length - 1
      const parts = (answers[i]?.parts ?? []) as unknown as ReturnPart[]

      if (last && status === "error") {
        const message = error?.message?.trim()
        return {
          id: `${i}`,
          question,
          state: {
            status: "failed",
            question,
            message: message && message.length > 0 ? message : "The answer never arrived.",
          },
        }
      }

      /*
       * The in-flight turn reads its parts WHILE streaming rather than after:
       * those parts are the reading log the loading state draws. Only the last
       * turn can be in flight — an earlier one has an assistant message that
       * has already settled.
       */
      if (last && (status === "submitted" || status === "streaming")) {
        /*
         * The answer as it arrives, built by the SAME functions as the
         * settled answer below, so nothing the reader is already reading
         * changes when the turn settles: the verdict and figures the moment
         * `fileReturn` lands, the prose word by word.
         */
        const filed = selectFiledReturn(parts)
        return {
          id: `${i}`,
          question,
          state: {
            status: "asking",
            question,
            steps: askSteps(parts),
            text: proseFrom(parts),
            filed,
            read: filed ? toolReadsFrom(parts) : [],
            shown: filed ? shownFrom(parts, filed) : [],
          },
        }
      }

      // `ready` with no assistant turn yet is the tick between the send and
      // the SDK moving to `submitted`.
      if (!answers[i]) {
        if (stoppedRef.current.has(i)) {
          return {
            id: `${i}`,
            question,
            state: { status: "stopped", question, steps: [], durationMs: sinceAsked(askedAt) },
          }
        }
        return { id: `${i}`, question, state: { status: "asking", question, steps: [] } }
      }

      const filed = selectFiledReturn(parts)
      // Stopped before anything was filed: the steps are what it read, the
      // answer is the one it never wrote. Stopped AFTER filing is an answer.
      if (!filed && stoppedRef.current.has(i)) {
        return {
          id: `${i}`,
          question,
          state: {
            status: "stopped",
            question,
            steps: askSteps(parts),
            durationMs: sinceAsked(askedAt),
          },
        }
      }
      const body = proseFrom(parts)
      return {
        id: `${i}`,
        question,
        state: {
          status: "answered",
          answer: {
            question,
            filed,
            body,
            read: toolReadsFrom(parts),
            shown: shownFrom(parts, filed),
            scope: scopes[i] ?? null,
            // Nothing filed means nothing to lay out — the empty form is prose
            // and its sources, which is exactly what there is.
            form: filed ? returnForm(filed) : "empty",
            meta: readAskTurnMeta(answers[i]?.metadata),
            // The SDK's ids are its own, not `Message.id` — see `AskAnswer`.
            messageId: null,
            unchecked: checkAnswerNumbers(parts, filed, body).unchecked,
          },
        },
      }
    })
  }, [questions, scopes, status, error, messages, askedAt])

  const state = turns.length > 0 ? turns[turns.length - 1].state : { status: "idle" as const }

  return {
    turns,
    state,
    conversationId,
    ask,
    follow,
    stop,
    askedAt,
    reset,
    /**
     * The newest turn's `ChatTurn` id, off the response header. The footer
     * prefers the id on the message metadata — that one is certainly the
     * right turn — and falls back to this when there is no metadata, which
     * is every turn that failed or was stopped before `finish`.
     */
    lastTurnId: lastTurnIdRef.current,
  }
}

function sinceAsked(askedAt: number | null): number {
  return askedAt === null ? 0 : Date.now() - askedAt
}
