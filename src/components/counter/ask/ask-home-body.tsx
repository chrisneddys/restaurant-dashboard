"use client"

import { useState } from "react"
import { usePathname } from "next/navigation"
import { CneMark } from "@/components/counter/brand/cne-mark"
import { describeAskContext } from "@/lib/counter/ask-context"
import { useAsk } from "@/lib/counter/use-ask"
import { AskComposer } from "./ask-composer"
import type { AskHomeProps } from "./ask-home"
import { AskVoice } from "./ask-voice"
import { AskThread } from "./thread"
import { useAskThread } from "./use-ask-thread"

/** The live half of `AskHome`: the box, and the answer opening under it. */
export function AskHomeBody({ params, storeName, today, suggestions }: AskHomeProps) {
  const pathname = usePathname()
  const context = describeAskContext({ pathname, params, storeName, today })
  const t = useAskThread(useAsk(), context)
  const [focusKey, setFocusKey] = useState(0)
  const started = t.turns.length > 0 || t.waiting.length > 0

  return (
    <>
      <div className="ath-dock">
        <AskComposer
          draftKey="ask-home"
          lead={<CneMark height={24} ai motion={t.busy ? "hop" : t.voiceState === "speaking" ? "talk" : "none"} />}
          hints={false}
          focusKey={focusKey}
          placeholder={started ? "Ask a follow-up" : `Ask anything about ${storeName ?? "your stores"}`}
          onSubmit={t.submit}
          busy={t.busy}
          onStop={t.stop}
          voice={
            <AskVoice stage="desk" onUtterance={t.submit} onBargeIn={t.interrupt} onStop={t.stop} onState={t.setVoiceState} speech={t.speech} />
          }
        />
      </div>
      {started ? (
        <div className="askhome__ans ath">
          <div className="askhome__x">
            <button
              type="button"
              className="ath-chip"
              onClick={() => {
                t.startOver()
                setFocusKey((k) => k + 1)
              }}
            >
              Close
            </button>
          </div>
          <AskThread
            inline
            turns={t.turns}
            waiting={t.waiting}
            liveSince={t.liveSince}
            onAsk={t.submit}
            onFresh={t.fresh}
            onRate={t.rate}
            onContinue={t.submit}
            scopeNow={t.scopeNow}
          />
        </div>
      ) : (
        <div className="ath-chips">
          {suggestions.map((q) => (
            <button type="button" className="ath-chip" key={q} onClick={() => t.submit(q)}>
              {q}
            </button>
          ))}
        </div>
      )}
    </>
  )
}
