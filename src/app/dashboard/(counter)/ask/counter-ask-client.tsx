"use client"

import { useEffect, useState } from "react"
import { usePathname } from "next/navigation"
import { Section, usePageChrome, type SwitchableStore } from "@/components/counter"
import {
  AskComposer,
  AskHead,
  AskStart,
  AskThread,
  AskVoice,
  PastAnswers,
  PickUp,
  RightNowHold,
  RightNowRows,
  ThreadHold,
} from "@/components/counter/ask"
// BY PATH, not through the ask barrel: both reach a `"use server"` module and
// the barrel is shared with the overview clients. See that barrel's own note.
import { ThreadActions } from "@/components/counter/ask/thread-actions"
import { useAskPage } from "@/components/counter/ask/use-ask-page"
import type { AskSections } from "@/lib/counter/adapters/ask"
import type { AskRightNowSections } from "@/lib/counter/adapters/ask-right-now"
import type { SectionSources } from "@/lib/counter/adapters/types"
import { ASK_STARTERS, type AskEffort } from "@/lib/counter/ask-context"

/**
 * ChrisnEddys AI on the desk — the same approved "A · Thread" screens as the
 * phone (owner, 2026-12-20), drawn for a wide window:
 *
 * ```
 * .ath-desk
 *   aside.ath-rail     Past answers, always there (search, Today / This week)
 *   .ath-col           a comfortable reading column
 *     AskHead          the CNE AI mark · new question
 *     …                start screen, or the thread
 *     .ath-dock        the desk composer, pinned to the bottom of the column:
 *                      Quick / Careful, the mic, send / stop
 * ```
 *
 * The page draws; `useAskPage` decides (shared with the phone).
 */
export function CounterAskClient({
  sections,
  params,
  stores,
  today,
  headings,
}: {
  /** The query string as PLAIN TEXT — a `URLSearchParams` loses its prototype crossing the RSC boundary. */
  params: string
  stores: SwitchableStore[]
  today: Date
  sections: SectionSources<AskSections & AskRightNowSections>
  /** "Good morning, Chris.", decided on the server. */
  headings: { greeting: string; since: string }
}) {
  const pathname = usePathname()
  // The ⌘K palette's "Ask about Ask" suggestions while this page is open.
  usePageChrome({ askSuggestions: ASK_STARTERS.map((s) => s.q) })
  const [effort, setEffort] = useState<AskEffort>("quick")
  const page = useAskPage({ params, pathname, route: pathname, stores, today, effort })
  const inThread = page.live.length > 0 || page.urlConversationId !== null
  const { busy, stop } = page

  // Escape stops the answer in flight, from anywhere but a text field (the
  // composer handles its own Escape).
  useEffect(() => {
    if (!busy) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA")) return
      stop()
    }
    document.addEventListener("keydown", onKey)
    return () => document.removeEventListener("keydown", onKey)
  }, [busy, stop])

  return (
    <>
      {/* Invisible. Loads the AI SDK chunk after hydration. */}
      {page.engineMount}
      <div className="ath ath-desk">
        <aside className="ath-rail" aria-label="Past answers">
          <AskHead title="Past answers" />
          <PastAnswers
            data={sections.conversations}
            query={page.query}
            onQuery={page.setQuery}
            today={today}
            currentId={page.urlConversationId}
            onOpen={page.openThread}
            onDeleteAll={page.deleteAll}
          />
        </aside>

        <div className="ath-col">
          <AskHead talking={page.voiceState === "speaking"} onNew={page.newThread} />

          {page.urlConversationId && page.opening ? (
            // Tapped, not loaded yet: its place is held at once. A thread that
            // is live on screen needs no placeholder for its own stored half.
            page.live.length === 0 ? <ThreadHold /> : null
          ) : page.urlConversationId ? (
            <Section bare title="This conversation" data={sections.thread} placeholder={<ThreadHold />}>
              {(t) =>
                t === null ? null : (
                  <>
                    <ThreadActions id={t.id} title={t.title} onDeleted={page.newThread} />
                    <AskThread
                      turns={page.storedTurns(t)}
                      foldAll={page.live.length > 0}
                      liveSince={null}
                      onAsk={page.submit}
                      onFresh={page.fresh}
                      onRate={page.rate}
                      onFork={page.fork}
                      onContinue={page.submit}
                      scopeNow={page.scopeNow}
                    />
                  </>
                )
              }
            </Section>
          ) : null}

          {page.live.length > 0 || page.waiting.length > 0 ? (
            <AskThread
              turns={page.live}
              waiting={page.waiting}
              liveSince={page.liveSince}
              onAsk={page.submit}
              onFresh={page.fresh}
              onRate={page.rate}
              onFork={page.fork}
              onContinue={page.submit}
              scopeNow={page.scopeNow}
            />
          ) : null}

          {!inThread ? (
            <AskStart
              greeting={headings.greeting}
              onAsk={page.submit}
              rightNow={
                <Section
                  bare
                  quietWhenEmpty
                  quietWhenFailed
                  title="Right now"
                  data={sections.rightNow}
                  placeholder={<RightNowHold />}
                >
                  {(items) => <RightNowRows items={items} onAsk={page.submit} />}
                </Section>
              }
            >
              <Section
                bare
                quietWhenEmpty
                quietWhenFailed
                title="Pick up where you left off"
                data={sections.conversations}
                placeholder={<div className="ath-block is-ph-chips" />}
              >
                {(items) => <PickUp items={items} onOpen={page.openThread} />}
              </Section>
            </AskStart>
          ) : null}

          <div className="ath-dock">
            <AskComposer
              draftKey="ask-question"
              placeholder={inThread ? "Ask a follow-up" : `Ask anything about ${page.context.store}`}
              onSubmit={page.submit}
              busy={page.busy}
              onStop={page.stop}
              effort={effort}
              onEffort={setEffort}
              voice={
                <AskVoice
                  stage="desk"
                  onUtterance={page.submit}
                  onBargeIn={page.interrupt}
                  onStop={page.stop}
                  onState={page.setVoiceState}
                  speech={page.speech}
                />
              }
            />
          </div>
        </div>
      </div>
    </>
  )
}
