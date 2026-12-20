"use client"

import {
  startTransition as reactTransition,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useOptimistic,
  useRef,
  useState,
} from "react"
import { useRouter } from "next/navigation"
import { useCounterTransition } from "@/components/counter/shell/counter-transition"
import type { SwitchableStore } from "@/components/counter/shell/store-switcher"
import type { VoiceState } from "@/components/counter/ask/voice"
import {
  deleteAllAskThreads,
  forkAskThread,
  rateAskTurn,
} from "@/lib/counter/actions/conversation"
import type { AskFeedback } from "@/lib/counter/ask-feedback"
import type { AskThread as StoredThread } from "@/lib/counter/adapters/ask"
import { describeAskContext, type AskEffort } from "@/lib/counter/ask-context"
import { askAnswer, askPending, askTurnsFor, type AskTurnView } from "@/lib/counter/ask-state"
import { readCounterParams } from "@/lib/counter/url-state"
import { useAskDeferred } from "@/lib/counter/use-ask-deferred"
import { streamingText, streamingVerdict } from "./thread-answer"
import { turnsFromStored, useSettledTurns, type ThreadTurn } from "./thread"
import type { AskSpeech } from "./ask-voice"

/**
 * EVERYTHING THE TWO ASK PAGES DECIDE, ONCE.
 *
 * The desk (`/dashboard/ask`) and the phone (`/m/ask`) were two ~800-line
 * near-copies of the same logic, kept identical by comments. They now share
 * this hook and differ only in what they draw around it:
 *
 *   - `?q=` asks once; `?c=` IS the thread and is written back as soon as the
 *     route names it (`replace`, the reader did not navigate);
 *   - the stored half of a thread is frozen when it is opened, so a follow-up
 *     never prints a turn twice (see the old clients' long notes, kept in git);
 *   - a question sent while an answer streams is drawn at once and QUEUED,
 *     then sent the moment the answer before it settles — the input never
 *     blocks; Stop clears that queue, and a question spoken over the answer
 *     (`interrupt`) stops it and goes first;
 *   - the rail is refreshed when a turn settles, so the new thread arrives
 *     named;
 *   - ratings, forks, delete-all, the history search (`?cq=`, debounced);
 *   - what voice should read aloud for the newest turn.
 */
export function useAskPage({
  params: paramsString,
  pathname,
  route,
  stores,
  today,
  effort,
}: {
  /** The query string as plain text. */
  params: string
  pathname: string
  /** Where this surface lives — `/m/ask` or `/dashboard/ask`. */
  route: string
  stores: SwitchableStore[]
  today: Date
  effort?: AskEffort
}) {
  const router = useRouter()
  const { pending: navigating, startTransition } = useCounterTransition()
  /*
   * THE ADDRESS THE READER JUST CHOSE, BEFORE THE SERVER HAS ANSWERED FOR IT.
   *
   * Opening a past answer, starting a new question and the thread taking its
   * address are all navigations, and the page used to stay exactly as it was
   * until the server's render for the new address came back: a tap on a past
   * answer did nothing visible for a full round trip. The new query string is
   * shown at once instead (React keeps it only while that navigation is in
   * flight, then the server's own value takes over), and `opening` tells the
   * page that the stored thread on hand is not the one being opened yet.
   */
  const [shownParams, showParams] = useOptimistic(paramsString)
  const serverConversationId = useMemo(() => new URLSearchParams(paramsString).get("c"), [paramsString])
  const params = useMemo(() => {
    const p = new URLSearchParams(shownParams)
    // Seven days when the URL names no window: "how did we do" means the week.
    if (!p.has("range") && !p.has("from") && !p.has("to")) p.set("range", "d7")
    return p
  }, [shownParams])
  const counterParams = useMemo(() => readCounterParams(params, today), [params, today])
  const question = (params.get("q") ?? "").trim()
  const urlConversationId = params.get("c")
  const storeName = stores.find((s) => s.id === counterParams.storeId)?.name ?? null

  const context = describeAskContext({ pathname, params, storeName, today, origin: params.get("asked") })
  const contextRef = useRef(context)
  const effortRef = useRef(effort)
  useLayoutEffect(() => {
    contextRef.current = context
    effortRef.current = effort
  })

  const engine = useAskDeferred(urlConversationId)
  const { turns: rawTurns, state, conversationId, ask, follow, stop, askedAt, reset, lastTurnId, engineMount } = engine

  const go = useCallback(
    (next: URLSearchParams, how: "push" | "replace" = "push") => {
      const qs = next.toString()
      const href = qs ? `${route}?${qs}` : route
      startTransition(() => {
        // React's own transition inside the shell's: the shown address may
        // only be set inside one, and a page drawn without a shell (a test)
        // has none.
        reactTransition(() => {
          showParams(qs)
          if (how === "push") router.push(href, { scroll: false })
          else router.replace(href, { scroll: false })
        })
      })
    },
    [route, router, startTransition, showParams],
  )

  /* ---- ask what the URL says, once per question and scope ---------------- */
  const askedRef = useRef<string | null>(null)
  const key = `${question} · ${context.sentence}`
  useEffect(() => {
    if (urlConversationId) return
    if (!question) {
      if (askedRef.current !== null) {
        askedRef.current = null
        reset()
      }
      return
    }
    if (askedRef.current === key) return
    askedRef.current = key
    ask(question, contextRef.current, effortRef.current ? { effort: effortRef.current } : undefined)
  }, [urlConversationId, question, key, ask, reset])

  /* ---- the thread takes the address -------------------------------------- */
  useEffect(() => {
    if (!conversationId || conversationId === urlConversationId) return
    const next = new URLSearchParams(params)
    next.set("c", conversationId)
    next.delete("q")
    go(next, "replace")
  }, [conversationId, urlConversationId, params, go])

  /* ---- the rail learns the turn's name when the turn settles ------------- */
  const wasAsking = useRef(false)
  useEffect(() => {
    const asking = askPending(state)
    if (wasAsking.current && !asking && conversationId) router.refresh()
    wasAsking.current = asking
  }, [state, conversationId, router])

  /* ---- send, or queue behind the answer in flight ------------------------ */
  const busy = askPending(state)
  const [waiting, setWaiting] = useState<string[]>([])
  const sendNow = useCallback(
    (q: string, fresh = false) => {
      const e = effortRef.current
      follow(q, contextRef.current, { ...(e ? { effort: e } : {}), ...(fresh ? { fresh: true } : {}) })
    },
    [follow],
  )
  const busyRef = useRef(busy)
  useLayoutEffect(() => {
    busyRef.current = busy
  })
  const submit = useCallback(
    (q: string) => {
      const t = q.trim()
      if (!t) return
      if (busyRef.current) setWaiting((w) => [...w, t])
      else sendNow(t)
    },
    [sendNow],
  )
  const fresh = useCallback((q: string) => sendNow(q, true), [sendNow])
  /*
   * Stop means stop: the answer in flight AND the questions queued behind it.
   * Otherwise the next waiting question went out the moment Stop was pressed.
   */
  const stopAll = useCallback(() => {
    setWaiting([])
    stop()
  }, [stop])
  /*
   * A question spoken over the answer goes FIRST: the answer stops, anything
   * typed and still waiting is dropped, and this is sent the moment the stop
   * settles (through the same outbox as any waiting question).
   */
  const interrupt = useCallback(
    (q: string) => {
      const t = q.trim()
      if (!t) return
      if (!busyRef.current) {
        sendNow(t)
        return
      }
      setWaiting([t])
      stop()
    },
    [sendNow, stop],
  )
  /*
   * The moment the answer in flight settles, the next waiting question moves
   * to the outbox (decided during render, from the change in `busy`), and the
   * effect below sends it. Each outbox entry is sent exactly once.
   */
  const [outbox, setOutbox] = useState<{ q: string; n: number } | null>(null)
  const [wasBusy, setWasBusy] = useState(busy)
  if (wasBusy !== busy) {
    setWasBusy(busy)
    if (!busy && waiting.length > 0) {
      setWaiting(waiting.slice(1))
      setOutbox({ q: waiting[0], n: (outbox?.n ?? 0) + 1 })
    }
  }
  const sentRef = useRef(0)
  useEffect(() => {
    if (!outbox || sentRef.current === outbox.n) return
    sentRef.current = outbox.n
    sendNow(outbox.q)
  }, [outbox, sendNow])

  /* ---- the stored half of a thread, frozen when it is opened -------------
   * Decided once per thread id: a thread opened from history shows all of its
   * stored turns; a thread this session started shows none, because its turns
   * are already on screen live. Kept by reference so the memoised answers
   * below it never re-render as the live turn streams. */
  const frozenRef = useRef<{ id: string; turns: ThreadTurn[] } | null>(null)
  const liveCountRef = useRef(0)
  useLayoutEffect(() => {
    liveCountRef.current = rawTurns.length
  })
  const storedTurns = useCallback((t: StoredThread): ThreadTurn[] => {
    const f = frozenRef.current
    if (f?.id === t.id) return f.turns
    const turns = liveCountRef.current > 0 ? [] : turnsFromStored(t.turns)
    frozenRef.current = { id: t.id, turns }
    return turns
  }, [])

  const settled = useSettledTurns(rawTurns)
  const live: ThreadTurn[] = askTurnsFor(settled as AskTurnView[], urlConversationId ? "" : question)

  /* ---- navigation -------------------------------------------------------- */
  const openThread = useCallback(
    (id: string) => {
      const next = new URLSearchParams(params)
      next.delete("q")
      next.set("c", id)
      go(next)
    },
    [params, go],
  )
  const newThread = useCallback(() => {
    const next = new URLSearchParams(params)
    next.delete("q")
    next.delete("c")
    next.delete("cq")
    reset()
    setWaiting([])
    frozenRef.current = null
    askedRef.current = null
    go(next)
  }, [params, go, reset])

  /* ---- history search, debounced into ?cq= ------------------------------- */
  const urlQuery = params.get("cq") ?? ""
  const [query, setQuery] = useState(urlQuery)
  useEffect(() => {
    if (query === urlQuery) return
    const t = setTimeout(() => {
      const next = new URLSearchParams(params)
      const q = query.trim()
      if (q) next.set("cq", q)
      else next.delete("cq")
      go(next, "replace")
    }, 300)
    return () => clearTimeout(t)
  }, [query, urlQuery, params, go])

  const deleteAll = useCallback(async () => {
    const r = await deleteAllAskThreads()
    if (!r.ok) return r.error
    setQuery("")
    newThread()
    return null
  }, [newThread, setQuery])

  const lastTurnIdRef = useRef(lastTurnId)
  useLayoutEffect(() => {
    lastTurnIdRef.current = lastTurnId
  })
  const rate = useCallback(async (chatTurnId: string | null, feedback: AskFeedback | null) => {
    const id = chatTurnId ?? lastTurnIdRef.current
    if (!id) return "This turn was not recorded, so it cannot be rated"
    const r = await rateAskTurn({ chatTurnId: id, feedback })
    return r.ok ? null : r.error
  }, [])
  const threadIdRef = useRef(urlConversationId)
  useLayoutEffect(() => {
    threadIdRef.current = urlConversationId
  })
  const fork = useCallback(
    (messageId: string) => {
      const id = threadIdRef.current
      if (!id) return
      void forkAskThread({ id, throughMessageId: messageId }).then((r) => {
        if (r.ok) openThread(r.id)
      })
    },
    [openThread],
  )

  /* ---- the live clock, only while asking ---------------------------------
   * The page hands down WHEN the question went out; the one line that prints
   * the seconds counts them itself (`ThreadThinking`). The count used to live
   * here as state, so the whole page — rail, thread, composer — was drawn
   * again ten times a second for as long as an answer took. */
  const liveSince = busy ? askedAt : null

  /* ---- voice ------------------------------------------------------------- */
  const [voiceState, setVoiceState] = useState<VoiceState>("off")
  const newest = live.at(-1) ?? null
  const speech = useMemo<AskSpeech | null>(() => {
    if (!newest || askedAt === null) return null
    const answer = askAnswer(newest.state)
    return {
      id: `${askedAt}:${newest.id}`,
      verdict: streamingVerdict(newest.state),
      prose: answer ? answer.body : streamingText(newest.state),
      done: !askPending(newest.state),
    }
  }, [newest, askedAt])

  /*
   * The thread named in the address is not the one the server last sent, so
   * the stored turns on hand belong to another thread (or to none): draw its
   * placeholder, never those turns.
   */
  const opening = urlConversationId !== serverConversationId

  const scopeNow = useMemo(() => ({ store: context.store, range: context.range }), [context.store, context.range])

  return {
    params,
    context,
    urlConversationId,
    opening,
    conversationId,
    live,
    waiting,
    busy,
    liveSince,
    engineMount,
    navigating,
    submit,
    fresh,
    stop: stopAll,
    interrupt,
    rate,
    fork,
    storedTurns,
    openThread,
    newThread,
    query,
    setQuery,
    deleteAll,
    scopeNow,
    voiceState,
    setVoiceState,
    speech,
  }
}
