"use client"

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import "@/styles/crew-inventory.css"
import type { CrewCountView } from "@/lib/checks/count-view"
import type { CountWeekView } from "@/lib/inventory/count-week"
import { COUNT_TEXT, sayRefusal, type CountText, type Lang } from "@/components/count-flow/text"
import { REFUSALS } from "@/lib/inventory/count-refusals"
import { waitingOnPhone, type CrewCountApi } from "./count-sync"
import { CrewCount } from "./crew-count"
import { pickLang, readLang, subscribeLang } from "./crew-lang"
import { buzz, glide } from "./motion"
import { Ico, LangSwitch } from "./parts"
import { CREW_TEXT } from "./words"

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
type PinAnswer = { pass?: string; firstName?: string; view?: CrewCountView; otherStores?: OtherStore[] }

async function post<R>(code: string, path: string, body: unknown): Promise<{ status: number; again: boolean; body: R & { error?: string } }> {
  const res = await fetch(`/api/checks/${encodeURIComponent(code)}/count/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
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
        const r = await post<{ closed?: boolean; weekDone?: boolean }>(code, "finish", { pass, countId })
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
      const r = await post<PinAnswer>(to.code, "pin", { pin: pin.current })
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
  const [digits, setDigits] = useState("")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const dots = useRef<HTMLDivElement>(null)
  // Items this phone entered with no signal and has not sent yet.
  const waiting = useSyncExternalStore(never, () => onPhone(code), () => 0)

  const submit = async (pin: string) => {
    setBusy(true)
    setError("")
    try {
      const r = await post<PinAnswer>(code, "pin", { pin })
      if (r.status !== 200 || !r.body.pass || !r.body.view) {
        // A PIN that doesn't open the count is said in the person's language.
        setError(r.status === 401 ? t.pinWrong : sayRefusal(t, r.body.error ?? REFUSALS.tryAgain))
        glide(dots.current, [0, -8, 8, -8, 8, 0].map((x) => ({ transform: `translateX(${x}px)` })), 320)
        buzz([20, 40, 20])
        setDigits("")
        return
      }
      onOk({ pass: r.body.pass, firstName: r.body.firstName ?? "" }, r.body.view, r.body.otherStores ?? [], pin)
    } catch {
      setError(t.offline)
      setDigits("")
    } finally {
      setBusy(false)
    }
  }

  // The fourth digit sends the PIN, from the handler and never from a state
  // updater: React may run an updater twice, and that would be two requests.
  const press = (d: string) => {
    if (busy || digits.length >= 4) return
    setError("")
    buzz(6)
    const nextDigits = digits + d
    setDigits(nextDigits)
    if (nextDigits.length === 4) void submit(nextDigits)
  }
  const erase = () => {
    if (!busy) setDigits((c) => c.slice(0, -1))
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) press(e.key)
      else if (e.key === "Backspace") erase()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  })

  return (
    <div className="cki-scr">
      <div className="cki-top"><img className="cki-logo" src="/checks-logo.png" alt="Chris N Eddy's" /><LangSwitch lang={lang} label={t.language} onPick={onLang} /></div>
      <div className="cki-body pin">
        <p className="cki-where"><b>{t.title}</b> · {storeName}</p>
        <h1 className="cki-disp">{t.enterPin}</h1>
        <p className="cki-lead">{waiting ? CREW_TEXT[lang].waiting(waiting) : t.pinHelp}</p>
        <div className="cki-dots" ref={dots} data-busy={busy || undefined} aria-label={t.digitsIn(digits.length)} role="status">
          {[0, 1, 2, 3].map((i) => <i key={i} data-on={i < digits.length || undefined} />)}
        </div>
        <p className="cki-err" role="alert">{busy ? t.checking : error || notice}</p>
        <div className="cki-pad">
          {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => (
            <button key={d} type="button" onClick={() => press(d)}>{d}</button>
          ))}
          <span />
          <button type="button" onClick={() => press("0")}>0</button>
          <button type="button" className="t" onClick={erase} aria-label={t.del}><Ico name="del" /></button>
        </div>
      </div>
    </div>
  )
}
