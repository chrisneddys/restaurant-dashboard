"use client"

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import dynamic from "next/dynamic"
import "@/styles/crew-inventory.css"
import type { Far } from "@/lib/checks/count-far"
import type { CrewCountView } from "@/lib/checks/count-view"
import type { CountWeekView } from "@/lib/inventory/count-week"
import { PinPad, type PinAnswer } from "@/components/crew-pin/pin-pad"
import { COUNT_TEXT, sayRefusal, type CountText, type Lang } from "@/components/count-flow/text"
import { REFUSALS } from "@/lib/inventory/count-refusals"
import { waitingOnPhone, type CrewCountApi } from "./count-sync"
import { pickLang, readLang, subscribeLang } from "./crew-lang"
import { LangSwitch } from "./parts"
import { CREW_TEXT } from "./words"

// Everything after the PIN. Fetched as soon as the PIN is on screen, so it is
// there before the fourth digit and the inventory never waits for it in a walk-in.
const loadCount = () => import("./crew-count")
const CrewCount = dynamic(() => loadCount().then((m) => m.CrewCount), { ssr: false, loading: () => <p className="cki-wait" role="status" aria-busy="true" /> })

/**
 * The crew inventory count: the PIN step, then the count (`CrewCount`)
 * talking to the crew routes with the pass the PIN bought.
 *
 * The count is blind: nothing here says how much the app expects. Every item
 * is sent the moment it is entered, and one with no signal waits on the phone
 * (`count-sync.ts`), so closing the page loses nothing; opening the link
 * again and entering the PIN picks the count up. The pass and the PIN live in
 * this page's memory only, like the daily check's.
 */

type Who = { pass: string; firstName: string }
type OtherStore = { code: string; name: string }
type SignIn = { pass?: string; firstName?: string; view?: CrewCountView; otherStores?: OtherStore[] }

async function post<R>(code: string, path: string, body: unknown, keepalive = false): Promise<{ status: number; again: boolean; body: R & { error?: string } }> {
  const res = await fetch(`/api/checks/${encodeURIComponent(code)}/count/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    keepalive,
  })
  return { status: res.status, again: res.status === 429 || res.status >= 500, body: await res.json().catch(() => ({})) }
}

const never = () => () => {}
const onPhone = (code: string) => {
  try {
    return waitingOnPhone(window.localStorage, code)
  } catch {
    return 0
  }
}

export function CrewCountClient({ code: linkCode, storeName: linkStore }: { code: string; storeName: string }) {
  // The store being counted. It starts as the link's own store; a manager
  // switched on at several stores can change it after the PIN.
  const [at, setAt] = useState({ code: linkCode, storeName: linkStore })
  const { code, storeName } = at
  const [others, setOthers] = useState<OtherStore[]>([])
  const [picking, setPicking] = useState(false)
  const [switchError, setSwitchError] = useState("")
  // Held in this page's memory only, like the pass, so changing store does
  // not ask for the PIN again. Gone when the page closes.
  const pin = useRef("")
  const switching = useRef(false)
  const lang = useSyncExternalStore(subscribeLang, readLang, () => "en" as Lang)
  const t = COUNT_TEXT[lang]
  useEffect(() => {
    void loadCount().catch(() => {})
  }, [])
  // The tab's name in the page's language. The server can only send it in
  // one, and puts its own back as the page finishes loading, so this holds it.
  useEffect(() => {
    const want = `${t.title} · Chris N Eddy's`
    const hold = () => {
      if (document.title !== want) document.title = want
    }
    hold()
    const watch = new MutationObserver(hold)
    watch.observe(document.head, { childList: true, subtree: true, characterData: true })
    return () => watch.disconnect()
  }, [t.title])
  const [who, setWho] = useState<Who | null>(null)
  const [opened, setOpened] = useState<CrewCountView | null>(null)
  const [notice, setNotice] = useState("")

  const pass = who?.pass ?? ""
  const api = useMemo<CrewCountApi>(
    () => ({
      save: async (input) => {
        const r = await post<{ countId?: string; closed?: boolean; weekDone?: boolean; moved?: boolean }>(code, "save", { pass, ...input })
        if (r.status === 401) return { ok: false, error: "", signedOut: true }
        if (r.status !== 200 || !r.body.countId) {
          return {
            ok: false,
            error: r.body.error ?? REFUSALS.saveFailed, again: r.again,
            closed: r.body.closed === true,
            weekDone: r.body.weekDone === true,
            moved: r.body.moved === true,
          }
        }
        return { ok: true, countId: r.body.countId }
      },
      finish: async (countId) => {
        const r = await post<{ closed?: boolean; weekDone?: boolean }>(code, "finish", { pass, countId }, true)
        if (r.status === 401) return { ok: false, error: "", signedOut: true }
        if (r.status !== 200) {
          return {
            ok: false,
            error: r.body.error ?? REFUSALS.finishFailed, again: r.again,
            closed: r.body.closed === true,
            weekDone: r.body.weekDone === true,
          }
        }
        return { ok: true }
      },
      refresh: async () => {
        const r = await post<{ view?: CrewCountView }>(code, "state", { pass })
        if (r.status === 401) return "signed-out"
        return r.status === 200 && r.body.view ? r.body.view : null
      },
      change: async (input) => {
        const r = await post<{ closed?: boolean; moved?: boolean }>(code, "change", { pass, ...input })
        if (r.status === 401) return { ok: false, error: "", signedOut: true }
        if (r.status !== 200) {
          return { ok: false, error: r.body.error ?? REFUSALS.saveFailed, again: r.again, closed: r.body.closed === true, moved: r.body.moved === true }
        }
        return { ok: true }
      },
      setWeek: async (countId, week) => {
        const r = await post<{ week?: CountWeekView; closed?: boolean; weekDone?: boolean }>(code, "week", { pass, countId, week })
        if (r.status === 401) return { ok: false, error: "", signedOut: true }
        if (r.status !== 200 || !r.body.week) {
          return { ok: false, error: r.body.error ?? REFUSALS.tryAgain, closed: r.body.closed === true, weekDone: r.body.weekDone === true }
        }
        return { ok: true, week: r.body.week }
      },
      far: async (countId, countItemId) => (await post<{ far?: Far | null }>(code, "far", { pass, countId, countItemId })).body.far ?? null,
      ask: async (countItemId) => (await post(code, "ask", { pass, countItemId })).status === 200,
    }),
    [code, pass],
  )

  const signedIn = (w: Who, v: CrewCountView, more: OtherStore[], usedPin: string) => {
    pin.current = usedPin
    setNotice("")
    setWho(w)
    setOpened(v)
    setOthers(more)
  }

  /** The same PIN, asked of the other store: it decides for itself whether to let them in. */
  const goTo = async (to: OtherStore) => {
    // One store at a time: a second tap while the first is answering is ignored.
    if (switching.current) return
    switching.current = true
    setSwitchError("")
    try {
      const r = await post<SignIn>(to.code, "pin", { pin: pin.current })
      if (r.status !== 200 || !r.body.pass || !r.body.view) return setSwitchError(r.status === 401 ? t.pinWrong : r.body.error ? sayRefusal(t, r.body.error) : t.offline)
      setAt({ code: to.code, storeName: to.name })
      signedIn({ pass: r.body.pass, firstName: r.body.firstName ?? "" }, r.body.view, r.body.otherStores ?? [], pin.current)
      setPicking(false)
    } catch {
      setSwitchError(t.offline)
    } finally {
      switching.current = false
    }
  }

  if (!who || !opened) {
    return (
      <main className="ct-root cki" lang={lang}>
        <Pin
          code={code}
          storeName={storeName}
          lang={lang}
          t={t}
          notice={notice}
          onLang={pickLang}
          onOk={(w, v, more, usedPin) => {
            signedIn(w, v, more, usedPin)
            // Someone who counts several stores says which one first, so a
            // count never lands on the wrong store by habit.
            setPicking(more.length > 0)
          }}
        />
      </main>
    )
  }
  if (picking) {
    return (
      <main className="ct-root cki" lang={lang}>
        <div className="cki-scr" data-in="r">
          <div className="cki-top"><img className="cki-logo" src="/checks-logo.png" alt="Chris N Eddy's" /><LangSwitch lang={lang} label={t.language} onPick={pickLang} /></div>
          <div className="cki-body">
            <h1 className="cki-disp">{t.whichStore}</h1>
            <div className="cki-stores">
              {[{ code, name: storeName }, ...others].map((s) => (
                <button key={s.code} type="button" className={s.code === code ? "cki-big" : "cki-big q"} onClick={() => void goTo(s)}>{s.name}</button>
              ))}
            </div>
            <p className="cki-err" role="alert">{switchError}</p>
          </div>
        </div>
      </main>
    )
  }
  return (
    <main className="ct-root cki" lang={lang}>
      <CrewCount
        key={who.pass}
        code={code}
        storeName={storeName}
        lang={lang}
        t={t}
        firstName={who.firstName}
        initial={opened}
        api={api}
        sendsAlone
        onLang={pickLang}
        onSignedOut={() => {
          pin.current = ""
          setWho(null)
          setNotice(t.timedOut)
        }}
        storeButton={
          others.length > 0
            ? (busy) => (
                <button
                  type="button"
                  className="cki-chip"
                  onClick={() => {
                    setSwitchError(busy ? CREW_TEXT[lang].sendFirst : "")
                    setPicking(!busy)
                  }}
                >
                  {switchError && busy ? switchError : t.changeStore(storeName)}
                </button>
              )
            : undefined
        }
      />
    </main>
  )
}

function Pin({ code, storeName, lang, t, notice, onLang, onOk }: {
  code: string
  storeName: string
  lang: Lang
  t: CountText
  notice: string
  onLang: (l: Lang) => void
  onOk: (w: Who, v: CrewCountView, others: OtherStore[], pin: string) => void
}) {
  const [error, setError] = useState("")
  // Items this phone entered with no signal and has not sent yet.
  const waiting = useSyncExternalStore(never, () => onPhone(code), () => 0)

  const ask = async (pin: string): Promise<PinAnswer> => {
    try {
      const { status, body } = await post<SignIn>(code, "pin", { pin })
      const { pass, view } = body
      if (status === 200 && pass && view) return () => onOk({ pass, firstName: body.firstName ?? "" }, view, body.otherStores ?? [], pin)
      // A PIN that doesn't open the count is said in the person's language.
      setError(status === 401 ? t.pinWrong : sayRefusal(t, body.error ?? REFUSALS.tryAgain))
      return "refused"
    } catch {
      setError(t.offline)
      return "offline"
    }
  }

  return (
    <PinPad
      lang={lang}
      langSwitch={<LangSwitch lang={lang} label={t.language} onPick={onLang} />}
      what={t.title}
      store={storeName}
      help={waiting ? CREW_TEXT[lang].waiting(waiting) : t.pinHelp}
      message={error || notice}
      onType={() => setError("")}
      onPin={ask}
    />
  )
}
