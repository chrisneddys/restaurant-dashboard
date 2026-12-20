"use client"

import { useEffect } from "react"
import { warmAskRoute } from "./ask-warm"
import { useAsk } from "./use-ask"

/** Everything `useAsk` returns, as one value a host can publish upward. */
export type AskEngine = ReturnType<typeof useAsk>

/**
 * The model wiring as a mountable, invisible component.
 *
 * This file is the second of the two places `@ai-sdk/react` and `ai` enter a
 * client bundle (`components/counter/ask/ask-mount.tsx` is the first, for the
 * ⌘K palette). It exists for the same reason ask-mount does: a hook cannot be
 * lazily imported, but a component that CALLS the hook can. The two Ask pages
 * render this through `next/dynamic` (see `use-ask-deferred.tsx`) so the SDK
 * rides in an async chunk that starts loading at hydration instead of sitting
 * in the routes' first-load JavaScript.
 *
 * It renders nothing. Its whole output is the `onEngine` callback, re-fired
 * whenever the conversation's data changes — the effect deps are the three
 * DATA halves of the engine (`useAsk`'s callbacks are stable), so a parent
 * storing the engine in state re-renders exactly as often as it did when it
 * called `useAsk` directly.
 */
export function AskEngineHost({
  initialConversationId,
  onEngine,
}: {
  initialConversationId: string | null
  /** The engine, and the address (`?c=`) its `conversationId` was read under. */
  onEngine: (engine: AskEngine, address: string | null) => void
}) {
  const engine = useAsk(initialConversationId)

  // Once per page view: get the answer route ready while the owner is still
  // typing (see GET in `app/api/chat/route.ts`). Nothing comes back.
  useEffect(() => {
    warmAskRoute()
  }, [])

  useEffect(() => {
    onEngine(engine, initialConversationId)
    // Deps are the four DATA halves on purpose: `ask`/`follow`/`stop`/`reset`
    // are stable useCallbacks inside useAsk, and publishing on every render
    // would loop through the parent's setState. `askedAt` joins them because
    // the turn footer counts live seconds from it; it moves once per question,
    // not per tick, so it costs one extra publish per send.
    // `lastTurnId` joins them so a turn that FAILED still publishes an id the
    // footer can rate: it arrives on the response header rather than on
    // `finish`, so nothing else in this list is guaranteed to move with it.
  }, [
    engine.turns,
    engine.state,
    engine.conversationId,
    engine.askedAt,
    engine.lastTurnId,
    // Leaving for an address must publish even when nothing else moved.
    initialConversationId,
    onEngine,
  ])

  return null
}
