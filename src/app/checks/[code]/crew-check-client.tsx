"use client"

import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react"
import type { ActiveCheck, CrewView } from "@/lib/checks/crew"
import { crewHelpPhotoUrl } from "@/lib/checks/help"
import { shortStoreName } from "@/lib/checks/names"
import { ChatStore } from "./chat-store"
import { makeClock } from "./crew-clock"
import { Icon, LangToggle } from "./crew-bits"
import { Done, type Receipt } from "./crew-done"
import { Home } from "./crew-home"
import { Pin, type Who } from "./crew-pin"
import { setLang, T, useLang } from "./crew-strings"
import { chatReady, CrewWork, warmSheets } from "./crew-work"
import { IDLE_AFTER_MS, nextPollDelay } from "./poll-delay"

export { T }

/**
 * The crew flow, one job per screen: store page -> PIN -> shared checklist ->
 * done. Built for wet or gloved hands: rows 60px tall, keys 64px and up, and
 * the bottom button always says what is next.
 *
 * The checklist is one shared form per check per day. Every tap is saved on
 * the server straight away with the person's name and the time, and every
 * phone on the check refreshes every few seconds, so two people can split a
 * list without redoing each other's tasks. Crew can open the list as soon as
 * the check opens; Submit unlocks only inside its window.
 *
 * This file is the screens and the refresh. The list and what opens from it
 * are in `crew-work.tsx`, the ticks in `tick-queue.ts`, the conversation in
 * `chat-store.ts` and `crew-chat.tsx`.
 */

type Screen = "home" | "pin" | "work" | "done"
type SignedIn = Who & { kind: string; chat: ChatStore; chatFirst: boolean }

type StateAnswer = { unchanged?: boolean; view?: CrewView }

/** How long the PIN waits for the conversation before the list opens without it. */
const CHAT_WAIT_MS = 1_500

/**
 * The new view, with every part that did not change kept as it was, so one
 * person's tick redraws one row on everyone's phone.
 */
function keepSame(was: CrewView, next: CrewView): CrewView {
  const same = (a: ActiveCheck): ActiveCheck => {
    const old = was.open.find((o) => o.kind === a.kind && o.day === a.day)
    if (!old) return a
    const marks = new Map(old.marks.map((m) => [m.markId, m]))
    return {
      ...a,
      sections: JSON.stringify(old.sections) === JSON.stringify(a.sections) ? old.sections : a.sections,
      // A mark is a row that is never edited; only its photo can go.
      marks: a.marks.map((m) => {
        const o = marks.get(m.markId)
        return o && o.hasPhoto === m.hasPhoto ? o : m
      }),
    }
  }
  return { ...next, open: next.open.map(same), active: next.active && same(next.active) }
}

export function CrewCheckClient({ code, initial }: { code: string; initial: CrewView }) {
  const [view, setView] = useState<CrewView>(initial)
  const takeView = useCallback((v: CrewView) => setView((was) => keepSame(was, v)), [])
  // Fetch the sheets' code as soon as the page is up, while the phone still has
  // the signal that loaded it: crew reach the list a PIN later, often in a back
  // room with none, and a sheet whose code never arrived could not open there.
  useEffect(warmSheets, [])
  const lang = useLang()
  const t = T[lang]
  const [clock] = useState(() => makeClock(initial.serverNow))
  const [screen, setScreen] = useState<Screen>("home")
  const [who, setWho] = useState<SignedIn | null>(null)
  const [receipt, setReceipt] = useState<Receipt | null>(null)
  // The card the crew member tapped. Morning and Night can be open at once,
  // and either can be worked on. Once one is picked it stays the one on
  // screen: if it closes, the list is gone, never swapped for the other.
  const [picked, setPicked] = useState<string | null>(null)
  const active = picked ? (view.open.find((a) => a.kind === picked) ?? null) : view.active

  // The how-to photos of the open check, fetched and decoded while the phone
  // still has the signal that loaded the page, for the same reason as the
  // sheets above: a crew member opens a how-to a PIN and a walk later, and
  // waiting on the photo then is the second it used to take. A handful per
  // store (the owner adds them by hand), so all of them, not just the first.
  const helpKeys = (active?.sections ?? []).flatMap((s) => s.items.flatMap((i) => i.help?.photos ?? [])).join("\n")
  const warmPhotos = useRef<HTMLImageElement[]>([])
  useEffect(() => {
    if (!helpKeys) return
    const keys = helpKeys.split("\n")
    const idle = window.requestIdleCallback ?? ((f: () => void) => window.setTimeout(f, 200))
    idle(() => {
      warmPhotos.current = keys.map((key) => {
        const img = new Image()
        img.decoding = "async"
        img.src = crewHelpPhotoUrl(code, key)
        img.decode().catch(() => {})
        return img
      })
    })
  }, [code, helpKeys])

  // Keeps every phone on the check in step: others' ticks, the window
  // opening or locking, someone else submitting. With the version of the
  // view on screen, the server answers "unchanged" from one small query and
  // only sends the whole view when something did change.
  const refresh = useCallback(
    async (version?: string) => {
      try {
        const q = version ? `?v=${encodeURIComponent(version)}` : ""
        const res = await fetch(`/api/checks/${encodeURIComponent(code)}/state${q}`, { cache: "no-store" })
        if (!res.ok) return false
        const body = (await res.json()) as StateAnswer
        if (body.view) takeView(body.view)
        return true
      } catch {
        return false
      }
    },
    [code, takeView],
  )
  // The version of the view on screen when the timer fires, not when it
  // started. An answer means there is signal: the conversation catches up on
  // anything it could not read or send, with no timer of its own.
  const poll = useEffectEvent(async () => {
    const chat = who?.chat
    if (await refresh(view.version)) void chat?.sync()
  })
  // The last tap or key on the page: a screen nobody has touched for a while
  // asks less often (poll-delay.ts).
  const lastTouch = useRef(0)
  useEffect(() => {
    lastTouch.current = Date.now()
  }, [])
  // Waits are worked out from the view on screen each time: see poll-delay.ts.
  const delay = useEffectEvent(() => nextPollDelay(view, Date.now() - lastTouch.current >= IDLE_AFTER_MS, clock.now()))
  useEffect(() => {
    if (screen === "done") return
    // Nothing while the phone is locked or the tab is in the background; one
    // check straight away when it comes back, then the timer again.
    let id: number | undefined
    const stop = () => {
      if (id !== undefined) window.clearTimeout(id)
      id = undefined
    }
    const start = () => {
      stop()
      id = window.setTimeout(() => {
        void poll()
        start()
      }, delay())
    }
    const onVisibility = () => {
      if (document.hidden) return stop()
      // Someone just unlocked the phone or came back to the tab.
      lastTouch.current = Date.now()
      void poll()
      start()
    }
    // The first touch on a screen left alone goes back to the short wait now,
    // not after the long one runs out.
    const onTouch = () => {
      const wasIdle = Date.now() - lastTouch.current >= IDLE_AFTER_MS
      lastTouch.current = Date.now()
      if (wasIdle && !document.hidden) start()
    }
    if (!document.hidden) start()
    document.addEventListener("visibilitychange", onVisibility)
    document.addEventListener("pointerdown", onTouch, { passive: true })
    document.addEventListener("keydown", onTouch)
    return () => {
      stop()
      document.removeEventListener("visibilitychange", onVisibility)
      document.removeEventListener("pointerdown", onTouch)
      document.removeEventListener("keydown", onTouch)
    }
    // A new view (a window opened, a list changed) re-plans the wait from it.
  }, [screen, view.version])

  const signOut = useCallback(() => {
    who?.chat.dispose()
    setWho(null)
    setReceipt(null)
    setScreen("home")
    void refresh()
  }, [refresh, who])

  /**
   * The PIN is good. The conversation is read before the screen changes, so
   * something new from the owner is the first thing seen; a slow answer never
   * holds the list back for long.
   */
  const signIn = async (check: ActiveCheck, w: Who) => {
    who?.chat.dispose()
    const chat = new ChatStore(code, check.kind, w, check.day)
    let ready = false
    if (check.chat.mark) {
      const both = Promise.all([chat.sync(check.chat.mark), chatReady()]).then(([, code]) => {
        ready = code
      })
      await Promise.race([both, new Promise((r) => window.setTimeout(r, CHAT_WAIT_MS))])
    }
    setWho({ ...w, kind: check.kind, chat, chatFirst: ready && chat.read().unread > 0 })
    setScreen("work")
  }

  const chat = who?.chat
  useEffect(() => chat?.connect(), [chat])

  // The check closed or was submitted under someone's feet.
  const gone = (screen === "work" || screen === "pin") && !active
  const at = gone ? "home" : screen
  useEffect(() => {
    // Braces matter: newer browsers return a promise from this.
    window.scrollTo?.({ top: 0, behavior: "instant" })
  }, [at])

  return (
    <main className="ct-root crwpg" lang={lang}>
      <div className="crw__col">
        {(at === "home" || at === "pin") && (
          <header className="crw__top">
            {at === "pin" && active ? (
              <button type="button" className="crw__back" onClick={() => setScreen("home")}>
                <Icon name="back" size={20} /> {active.label[lang]}
              </button>
            ) : (
              <img src="/checks-logo.png" alt="Chris N Eddy's" />
            )}
            <LangToggle lang={lang} setLang={setLang} />
          </header>
        )}
        {at === "home" && (
          <Home
            view={view}
            t={t}
            lang={lang}
            clock={clock}
            notice={gone ? t.closedWhile : null}
            onStart={(kind) => {
              setPicked(kind)
              setScreen(who && who.kind === kind && view.open.some((a) => a.kind === kind) ? "work" : "pin")
            }}
          />
        )}
        {at === "pin" && active && <Pin key={active.kind} code={code} t={t} lang={lang} kind={active.kind} onOk={(w) => signIn(active, w)} />}
        {at === "work" && active && who && (
          <CrewWork
            key={`${active.kind}.${active.day}.${who.pass}`}
            {...{ code, t, lang, setLang, active, who, clock }}
            store={shortStoreName(view.store.name)}
            chat={who.chat}
            chatFirst={who.chatFirst}
            onView={takeView}
            onDone={(r) => {
              setReceipt(r)
              setScreen("done")
            }}
            onSignedOut={signOut}
          />
        )}
        {at === "done" && receipt && <Done t={t} lang={lang} receipt={receipt} chat={who?.chat ?? null} firstName={who?.firstName ?? ""} onHome={signOut} />}
      </div>
    </main>
  )
}
