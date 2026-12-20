"use client"

import { useState } from "react"
import { usePathname } from "next/navigation"
import { Section, type SwitchableStore } from "@/components/counter"
import { AskHead, AskStart, AskThread, AskVoice, PastAnswers, PhoneComposer, PickUp, ThreadHold } from "@/components/counter/ask"
// BY PATH, not through the ask barrel: both reach a `"use server"` module and
// the barrel is shared with the overview clients. See that barrel's own note.
import { ThreadActions } from "@/components/counter/ask/thread-actions"
import { useAskPage } from "@/components/counter/ask/use-ask-page"
import type { AskSections } from "@/lib/counter/adapters/ask"
import type { SectionSources } from "@/lib/counter/adapters/types"
import { ASK_PHONE_ROUTE } from "@/lib/counter/ask-context"

/**
 * ChrisnEddys AI on the phone — the approved "A · Thread" design (owner,
 * 2026-12-20): start (C4A1), thinking (C4A2), the answer (C4A3), a follow-up
 * (C4A4) and Past answers (C4A5).
 *
 * The page draws; `useAskPage` decides (shared with the desk). The question
 * box is not here: it lives in the bottom bar's ask-mode pill, portalled into
 * `#m-ask-slot` by `PhoneComposer`, with the mic beside it.
 *
 * A FRAGMENT at the top: `.ct-root.ct-phone`, `.mtop` and `.mscroll` belong
 * to `(mobile)/m/(counter)/layout.tsx`.
 */
export function CounterPhoneAskClient({
  params,
  sections,
  stores,
  today,
  headings,
}: {
  /** The query string as PLAIN TEXT — a `URLSearchParams` loses its prototype crossing the RSC boundary. */
  params: string
  sections: SectionSources<AskSections>
  stores: SwitchableStore[]
  today: Date
  /** "Good morning, Chris.", decided on the server. */
  headings: { greeting: string; since: string }
}) {
  const pathname = usePathname()
  const page = useAskPage({ params, pathname, route: ASK_PHONE_ROUTE, stores, today })
  const [history, setHistory] = useState(() => page.query !== "")
  const inThread = page.live.length > 0 || page.urlConversationId !== null

  const open = (id: string) => {
    setHistory(false)
    page.openThread(id)
  }
  const fresh = () => {
    setHistory(false)
    page.newThread()
  }

  return (
    <>
      {/* Invisible. Loads the AI SDK chunk after hydration. */}
      {page.engineMount}
      <div className="ath ath--phone">
        {history ? (
          <>
            <AskHead title="Past answers" onBack={inThread ? () => setHistory(false) : undefined} onNew={fresh} />
            <PastAnswers
              data={sections.conversations}
              query={page.query}
              onQuery={page.setQuery}
              today={today}
              currentId={page.urlConversationId}
              onOpen={open}
              onDeleteAll={page.deleteAll}
            />
          </>
        ) : (
          <>
            <AskHead talking={page.voiceState === "speaking"} onSearch={() => setHistory(true)} onNew={fresh} />

            {page.urlConversationId ? (
              <Section bare title="This conversation" data={sections.thread} placeholder={<ThreadHold />}>
                {(t) =>
                  t === null ? null : (
                    <>
                      <ThreadActions id={t.id} title={t.title} onDeleted={page.newThread} />
                      <AskThread
                        turns={page.storedTurns(t)}
                        foldAll={page.live.length > 0}
                        liveMs={null}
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
                liveMs={page.liveMs}
                onAsk={page.submit}
                onFresh={page.fresh}
                onRate={page.rate}
                onFork={page.fork}
                onContinue={page.submit}
                scopeNow={page.scopeNow}
              />
            ) : null}

            {!inThread ? (
              <AskStart greeting={headings.greeting} onAsk={page.submit}>
                <Section
                  bare
                  quietWhenEmpty
                  quietWhenFailed
                  title="Pick up where you left off"
                  data={sections.conversations}
                  placeholder={<div className="ath-block is-ph-chips" />}
                >
                  {(items) => <PickUp items={items} onOpen={open} />}
                </Section>
              </AskStart>
            ) : null}
          </>
        )}
      </div>

      <PhoneComposer
        placeholder={inThread ? "Ask a follow-up" : "Ask anything"}
        onSubmit={page.submit}
        busy={page.busy}
        onStop={page.stop}
        voice={
          <AskVoice
            stage="phone"
            onUtterance={page.submit}
            onBargeIn={page.interrupt}
            onState={page.setVoiceState}
            speech={page.speech}
          />
        }
      />
    </>
  )
}

