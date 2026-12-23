"use client"

import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react"
import type { VoiceState } from "@/components/counter/ask/voice"
import { rateAskTurn } from "@/lib/counter/actions/conversation"
import type { AskFeedback } from "@/lib/counter/ask-feedback"
import type { AskContext } from "@/lib/counter/ask-context"
import type { AskEngine } from "@/lib/counter/ask-engine-host"
import { askAnswer, askFailure, askPending } from "@/lib/counter/ask-state"
import type { AskSpeech } from "./ask-voice"
import { useSettledTurns, type ThreadTurn } from "./thread"
import { streamingText, streamingVerdict } from "./thread-answer"
import { useAskQueue } from "./use-ask-queue"

/** What voice should read aloud for the newest turn, as it streams. */
export function speechOf(newest: ThreadTurn | null, askedAt: number | null): AskSpeech | null {
  if (!newest || askedAt === null) return null
  const answer = askAnswer(newest.state)
  return {
    id: `${askedAt}:${newest.id}`,
    verdict: streamingVerdict(newest.state),
    // A failure is said too: someone listening is not looking at the screen.
    prose: answer ? answer.body : (askFailure(newest.state) ?? streamingText(newest.state)),
    done: !askPending(newest.state),
  }
}

/**
 * One conversation held on a page that is about something else: the bottom bar
 * and the homepage box. The Ask pages have `useAskPage`, which also owns the
 * address and the stored half of a thread; this has neither.
 */
export function useAskThread(engine: AskEngine, context: AskContext) {
  const { turns: raw, state, follow, stop, reset, askedAt, lastTurnId, conversationId } = engine
  const contextRef = useRef(context)
  const lastTurnIdRef = useRef(lastTurnId)
  useLayoutEffect(() => {
    contextRef.current = context
    lastTurnIdRef.current = lastTurnId
  })

  const busy = askPending(state)
  const sendNow = useCallback((q: string) => follow(q, contextRef.current), [follow])
  const fresh = useCallback((q: string) => follow(q, contextRef.current, { fresh: true }), [follow])
  const { waiting, submit, stopAll, interrupt, clear } = useAskQueue({ busy, sendNow, stop })

  /** Forgets the thread here. It stays in Past answers. */
  const startOver = useCallback(() => {
    clear()
    reset()
  }, [clear, reset])

  const rate = useCallback(async (chatTurnId: string | null, feedback: AskFeedback | null) => {
    const id = chatTurnId ?? lastTurnIdRef.current
    if (!id) return "This turn was not recorded, so it cannot be rated"
    const r = await rateAskTurn({ chatTurnId: id, feedback })
    return r.ok ? null : r.error
  }, [])

  const turns = useSettledTurns(raw) as readonly ThreadTurn[]
  const newest = turns.at(-1) ?? null
  const [voiceState, setVoiceState] = useState<VoiceState>("off")
  const speech = useMemo(() => speechOf(newest, askedAt), [newest, askedAt])
  const scopeNow = useMemo(() => ({ store: context.store, range: context.range }), [context.store, context.range])

  return {
    turns,
    waiting,
    busy,
    liveSince: busy ? askedAt : null,
    askedAt,
    conversationId,
    submit,
    fresh,
    stop: stopAll,
    interrupt,
    startOver,
    rate,
    speech,
    voiceState,
    setVoiceState,
    scopeNow,
  }
}
