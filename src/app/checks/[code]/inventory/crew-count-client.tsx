"use client"

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import type { CrewCountView } from "@/lib/checks/count-view"
import type { CountWeekView } from "@/lib/inventory/count-week"
import { COUNT_TEXT, CountFlow, type CountApi, type CountText, type Lang } from "@/components/count-flow/count-flow"
import { sayRefusal } from "@/components/count-flow/text"
import { REFUSALS } from "@/lib/inventory/count-refusals"

/**
 * The crew inventory count: the PIN step, then the shared count screens
 * (`CountFlow`) talking to the crew routes with the pass the PIN bought.
 *
 * The count is blind: nothing here says how much the app expects. Every item
 * saves to the server the moment it is entered, so closing the page loses
 * nothing; opening the link again and entering the PIN picks the count up.
 * The pass lives in this page's memory only, like the daily check's.
 */

/** The same key the daily check page keeps, so a phone set to Spanish there opens in Spanish here. */
const LANG_KEY = "checks.lang"
const LANG_EVENT = "checks-lang"

function readLang(): Lang {
  try {
    const stored = window.localStorage.getItem(LANG_KEY)
    if (stored === "en" || stored === "es") return stored
  } catch {
    // Private mode: fall through to the phone's language.
  }
  return navigator.language?.toLowerCase().startsWith("es") ? "es" : "en"
}

function subscribeLang(onChange: () => void): () => void {
  window.addEventListener(LANG_EVENT, onChange)
  window.addEventListener("storage", onChange)
  return () => {
    window.removeEventListener(LANG_EVENT, onChange)
    window.removeEventListener("storage", onChange)
  }
}

type Who = { pass: string; firstName: string }
type OtherStore = { code: string; name: string }
type PinAnswer = { pass?: string; firstName?: string; view?: CrewCountView; otherStores?: OtherStore[] }
type Tx = CountText

async function post<R>(code: string, path: string, body: unknown): Promise<{ status: number; body: R & { error?: string } }> {
  const res = await fetch(`/api/checks/${encodeURIComponent(code)}/count/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
  return { status: res.status, body: await res.json().catch(() => ({})) }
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

  const pickLang = (l: Lang) => {
    try {
      window.localStorage.setItem(LANG_KEY, l)
    } catch {
      // Private mode: the choice is not kept.
    }
    window.dispatchEvent(new Event(LANG_EVENT))
  }

  const pass = who?.pass ?? ""
  const api = useMemo<CountApi>(
    () => ({
      save: async (input) => {
        const r = await post<{ countId?: string; closed?: boolean; weekDone?: boolean; moved?: boolean }>(code, "save", { pass, ...input })
        if (r.status === 401) return { ok: false, error: "", signedOut: true }
        if (r.status !== 200 || !r.body.countId) {
          return {
            ok: false,
            error: r.body.error ?? REFUSALS.saveFailed,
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
            error: r.body.error ?? REFUSALS.finishFailed,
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
          return { ok: false, error: r.body.error ?? REFUSALS.saveFailed, closed: r.body.closed === true, moved: r.body.moved === true }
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

  return (
    <main className="ct-root ckc ckb ckn" lang={lang}>
      <div className="ckc__col">
        <header className="ckb__band">
          <img src="/checks-logo.png" alt="Chris N Eddy's" />
          <span className="ckb__store">{storeName}</span>
          <div className="ckc__lang" role="group" aria-label={t.language}>
            <button type="button" aria-pressed={lang === "en"} onClick={() => pickLang("en")}>EN</button>
            <button type="button" aria-pressed={lang === "es"} onClick={() => pickLang("es")}>ES</button>
          </div>
        </header>

        {!who || !opened ? (
          <Pin
            code={code}
            t={t}
            notice={notice}
            onOk={(w, v, more, usedPin) => {
              signedIn(w, v, more, usedPin)
              // Someone who counts several stores says which one first, so a
              // count never lands on the wrong store by habit.
              setPicking(more.length > 0)
            }}
          />
        ) : picking ? (
          <div className="ckn__review ckn-rise">
            <h1>{t.whichStore}</h1>
            {[{ code, name: storeName }, ...others].map((s) => (
              <button
                key={s.code}
                type="button"
                className={s.code === code ? "ckc__btn" : "ckc__btn ckc__btn--ghost"}
                onClick={() => void goTo(s)}
              >
                {s.name}
              </button>
            ))}
            <div className="ckc__err" role="alert">{switchError}</div>
          </div>
        ) : (
          <>
            {others.length > 0 && (
              <button
                type="button"
                className="ckc__btn ckc__btn--ghost ckn__store"
                onClick={() => {
                  setSwitchError("")
                  setPicking(true)
                }}
              >
                {t.changeStore(storeName)}
              </button>
            )}
            <CountFlow
            key={who.pass}
            t={t}
            firstName={who.firstName}
            initial={opened}
            api={api}
            onSignedOut={() => {
              pin.current = ""
              setWho(null)
              setNotice(t.timedOut)
            }}
          />
          </>
        )}
      </div>
    </main>
  )
}

function Pin({
  code,
  t,
  notice,
  onOk,
}: {
  code: string
  t: Tx
  notice: string
  onOk: (w: Who, v: CrewCountView, others: OtherStore[], pin: string) => void
}) {
  const [digits, setDigits] = useState("")
  const [error, setError] = useState("")
  const [shake, setShake] = useState(false)
  const [busy, setBusy] = useState(false)

  const submit = async (pin: string) => {
    setBusy(true)
    setError("")
    try {
      const r = await post<PinAnswer>(code, "pin", { pin })
      if (r.status !== 200 || !r.body.pass || !r.body.view) {
        // A PIN that doesn't open the count is said in the person's language.
        setError(r.status === 401 ? t.pinWrong : sayRefusal(t, r.body.error ?? REFUSALS.tryAgain))
        setShake(true)
        setDigits("")
        window.setTimeout(() => setShake(false), 400)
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
    const nextDigits = digits + d
    setDigits(nextDigits)
    if (nextDigits.length === 4) void submit(nextDigits)
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) press(e.key)
      else if (e.key === "Backspace") setDigits((c) => c.slice(0, -1))
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  })

  return (
    <>
      <div style={{ display: "grid", gap: 4, textAlign: "center", marginTop: 8 }}>
        <h1>{t.title}</h1>
        <h2 style={{ marginTop: 10 }}>{t.enterPin}</h2>
        <p className="ckc__dim" style={{ margin: 0, fontSize: 14 }}>{t.pinHelp}</p>
      </div>
      <div className={`ckc__dots${shake ? " shake" : ""}`} aria-label={t.digitsIn(digits.length)} role="status">
        {[0, 1, 2, 3].map((i) => (
          <i key={i} className={i < digits.length ? "f" : i === digits.length ? "cur" : ""} />
        ))}
      </div>
      <div className="ckc__err" role="alert">{busy ? t.checking : error || notice}</div>
      <div className="ckc__pad">
        {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => (
          <button key={d} type="button" onClick={() => press(d)} aria-label={d}>{d}</button>
        ))}
        <span />
        <button type="button" onClick={() => press("0")} aria-label="0">0</button>
        <button type="button" className="x" onClick={() => setDigits((c) => c.slice(0, -1))} aria-label={t.del}>⌫ {t.del}</button>
      </div>
    </>
  )
}

