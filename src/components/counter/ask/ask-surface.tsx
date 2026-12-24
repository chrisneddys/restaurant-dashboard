"use client"

import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { Maximize2, Plus, X } from "lucide-react"
import { IntentLink } from "@/components/counter/shell/intent-link"
import type { SwitchableStore } from "@/components/counter/shell/store-switcher"
import { CneMark } from "@/components/counter/brand/cne-mark"
import { askHref, describeAskContext } from "@/lib/counter/ask-context"
import type { AskEngine } from "@/lib/counter/ask-engine-host"
import { warmAskRoute } from "@/lib/counter/ask-warm"
import { takeAskWanted } from "@/lib/counter/ask-wanted"
import type { PresetId, RangeId } from "@/lib/counter/date-range"
import { openRecordRef } from "@/lib/counter/open-record-ref"
import { clearDraft } from "@/components/counter/keep/use-draft"
import { AskComposer } from "./ask-composer"
import { AskMatches, useAskMatches } from "./ask-matches"
import { AskOpening } from "./ask-opening"
import { AskVoice } from "./ask-voice"
import { AskThread } from "./thread"
import { useAskThread } from "./use-ask-thread"

/**
 * THE ASK BAR, OPEN (owner's pick, 2026-12-22): one panel that grows up out of
 * the pill at the foot of every desk page.
 *
 * ```
 * dialog.askp[data-askp]
 *   .askp__head    Asking about {page or record}   + ⤢ ✕
 *   .askp__mid     the opening rows, or the conversation (scrolls)
 *   AskMatches     what the typed words could open
 *   .ath-dock      the box, where the pill was
 * ```
 *
 * ## Not a ModalDialog, on purpose
 *
 * Every other pop-up is modal. This one is asked about the page under it, so
 * the page stays readable, scrollable and undimmed: a `<dialog>` opened with
 * `show()`. That leaves three things to do by hand that `showModal()` does:
 * Escape, handing focus back, and closing on a press outside.
 *
 * ## Closing hides
 *
 * The conversation, the draft and an answer still on its way all stay. Stop is
 * the button that stops. A thread nobody has touched for half an hour starts
 * over the next time the bar is opened.
 *
 * ## How it is opened
 *
 * ⌘K, the pill, or anything on a page carrying `data-askabout="question"`: that
 * press is the question, so it is sent. Empty opens the box.
 */
const STALE_MS = 30 * 60_000

export function AskSurface({
  engine,
  pathname,
  params,
  storeName,
  today,
  leaf,
  windowed = true,
  stores,
  onSelectStore,
  presetId,
  onSelectPreset,
  suggestions = [],
  isDeveloper,
}: {
  engine: AskEngine
  pathname: string
  params: URLSearchParams
  storeName: string | null
  today: Date
  /** What the page calls itself: the invoice's vendor and number, the person's name. */
  leaf?: string
  /** False on a page the date range means nothing to. */
  windowed?: boolean
  stores?: SwitchableStore[]
  onSelectStore?: (id: string | null) => void
  presetId?: RangeId
  onSelectPreset?: (id: PresetId) => void
  /** The page's own suggested questions. */
  suggestions?: string[]
  isDeveloper?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [typed, setTyped] = useState("")
  const [focusKey, setFocusKey] = useState(0)
  const [voiceKey, setVoiceKey] = useState(0)
  const [host, setHost] = useState<HTMLElement | null>(null)
  const panel = useRef<HTMLDialogElement>(null)
  const back = useRef<HTMLElement | null>(null)
  const usedAt = useRef(0)

  const context = describeAskContext({ pathname, params, storeName, today })
  const onRecord = Boolean(leaf) && openRecordRef(context.at) !== null
  const t = useAskThread(engine, context)
  const { submit } = t
  const started = t.turns.length > 0 || t.waiting.length > 0

  const close = useCallback(() => {
    // Focus goes back only if it was in here: a press elsewhere has moved it already.
    const inside = panel.current?.contains(document.activeElement) ?? false
    setOpen(false)
    if (inside) (back.current?.isConnected ? back.current : document.querySelector<HTMLElement>(".askpill__main"))?.focus()
  }, [])

  const show = useCallback(() => {
    if (!panel.current?.open) back.current = document.activeElement as HTMLElement | null
    setOpen(true)
    setFocusKey((k) => k + 1)
    warmAskRoute()
  }, [])

  const ask = useCallback(
    (q: string) => {
      usedAt.current = Date.now()
      submit(q)
    },
    [submit],
  )

  const summon = useEffectEvent((question: string, voice = false) => {
    if (!open && !t.busy && usedAt.current > 0 && Date.now() - usedAt.current > STALE_MS) t.startOver()
    show()
    if (voice) setVoiceKey((k) => k + 1)
    if (question.trim()) ask(question)
  })

  useEffect(() => {
    setHost(document.body)
    // Pressed before this code arrived.
    const wanted = takeAskWanted()
    if (wanted) summon(wanted.question, wanted.voice)
  }, [])

  useLayoutEffect(() => {
    const d = panel.current
    if (!d) return
    if (open && !d.open) d.show()
    else if (!open && d.open) d.close()
  }, [open, host])

  // Opening a record or a page is the end of looking at the panel. The answer
  // is still here when the bar is pressed again.
  const [at, setAt] = useState(pathname)
  if (at !== pathname) {
    setAt(pathname)
    setOpen(false)
  }

  const onKey = useEffectEvent((e: KeyboardEvent) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
      e.preventDefault()
      if (open) close()
      else summon("")
      return
    }
    // A pop-up over the panel takes its own Escape.
    if (e.key === "Escape" && open && !e.defaultPrevented && !document.querySelector("dialog:modal")) {
      e.preventDefault()
      close()
    }
  })
  const onPress = useEffectEvent((e: MouseEvent) => {
    const el = e.target instanceof Element ? e.target : null
    const button = el?.closest("[data-askabout]")
    if (!button) return
    takeAskWanted()
    summon(button.getAttribute("data-askabout") ?? "", button.hasAttribute("data-askvoice"))
  })
  const onDown = useEffectEvent((e: PointerEvent) => {
    if (!open || !(e.target instanceof Element)) return
    if (panel.current?.contains(e.target) || e.target.closest("[data-askabout], dialog")) return
    close()
  })
  useEffect(() => {
    const key = (e: KeyboardEvent) => onKey(e)
    const press = (e: MouseEvent) => onPress(e)
    const down = (e: PointerEvent) => onDown(e)
    document.addEventListener("keydown", key)
    document.addEventListener("click", press)
    document.addEventListener("pointerdown", down)
    return () => {
      document.removeEventListener("keydown", key)
      document.removeEventListener("click", press)
      document.removeEventListener("pointerdown", down)
    }
  }, [])

  // A row was chosen instead of Enter: the box starts empty again.
  const [clearKey, setClearKey] = useState(0)
  const clearBox = () => {
    clearDraft("ask-bar")
    setClearKey((k) => k + 1)
  }
  const matches = useAskMatches({
    typed,
    on: open,
    isDeveloper,
    stores,
    onSelectStore,
    presetId,
    onSelectPreset,
    onAsk: (q) => {
      clearBox()
      ask(q)
    },
    onLeave: () => {
      clearBox()
      close()
    },
  })

  if (!host) return null

  return createPortal(
    <dialog ref={panel} className="ct-root ct-dialog askp" data-askp aria-label="Ask CNE AI">
      <div className="askp__head">
        <p>
          Asking about <b>{onRecord ? leaf : context.page}</b>
          {onRecord ? null : ` · ${[context.store, windowed ? context.range : null].filter(Boolean).join(" · ")}`}
        </p>
        {started ? (
          <button type="button" className="ath-ib" aria-label="New question" onClick={() => { t.startOver(); setFocusKey((k) => k + 1) }}>
            <Plus aria-hidden="true" />
          </button>
        ) : null}
        {/* While an answer is on its way the full page would show only the question. */}
        {t.busy ? null : (
          <IntentLink
            className="ath-ib"
            aria-label="Open full page"
            href={askHref({ question: "", params, origin: context.at ?? pathname, conversationId: t.conversationId })}
          >
            <Maximize2 aria-hidden="true" />
          </IntentLink>
        )}
        <button type="button" className="ath-ib" aria-label="Close" onClick={close}>
          <X aria-hidden="true" />
        </button>
      </div>

      <div className="askp__mid ath">
        {started ? (
          <AskThread
            turns={t.turns}
            waiting={t.waiting}
            liveSince={t.liveSince}
            onAsk={ask}
            onFresh={t.fresh}
            onRate={t.rate}
            onContinue={ask}
            scopeNow={t.scopeNow}
          />
        ) : open && !matches.open ? (
          <AskOpening suggestions={suggestions} today={today} onAsk={ask} />
        ) : null}
      </div>

      <AskMatches m={matches} />

      <div className="ath-dock askp__dock">
        <AskComposer
          key={clearKey}
          draftKey="ask-bar"
          lead={<CneMark height={24} ai motion={t.busy ? "hop" : t.voiceState === "speaking" ? "talk" : "none"} />}
          hints={false}
          focusKey={focusKey}
          placeholder={started ? "Ask a follow-up" : "Ask anything, or find an invoice, vendor or person"}
          onType={setTyped}
          onKeys={(e) => {
            // Escape puts the panel away. The answer carries on; Stop stops it.
            if (e.key !== "Escape") return matches.onKeys(e)
            e.preventDefault()
            close()
            return true
          }}
          listbox={matches.listbox}
          onSubmit={ask}
          busy={t.busy}
          onStop={t.stop}
          voice={
            <AskVoice
              stage="desk"
              startKey={voiceKey}
              onUtterance={ask}
              onBargeIn={t.interrupt} onStop={t.stop}
              onState={t.setVoiceState}
              speech={t.speech}
            />
          }
        />
      </div>
    </dialog>,
    host,
  )
}
