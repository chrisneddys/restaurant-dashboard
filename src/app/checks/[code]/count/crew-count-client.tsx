"use client"

import { useEffect, useMemo, useState, useSyncExternalStore } from "react"
import type { CrewCountView } from "@/lib/checks/count-view"
import { COUNT_TEXT, CountFlow, type CountApi, type CountText, type Lang } from "@/components/count-flow/count-flow"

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
type Tx = CountText

const FRACTIONS = [
  { v: 0.25, label: "¼" },
  { v: 0.5, label: "½" },
  { v: 0.75, label: "¾" },
] as const

const fmt = (n: number) => String(Math.round(n * 100) / 100)

async function post<R>(code: string, path: string, body: unknown): Promise<{ status: number; body: R & { error?: string } }> {
  const res = await fetch(`/api/checks/${encodeURIComponent(code)}/count/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
  return { status: res.status, body: await res.json().catch(() => ({})) }
}

export function CrewCountClient({ code, storeName }: { code: string; storeName: string }) {
  const lang = useSyncExternalStore(subscribeLang, readLang, () => "en" as Lang)
  const t = COUNT_TEXT[lang]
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
        const r = await post<{ countId?: string; closed?: boolean; weekDone?: boolean }>(code, "save", { pass, ...input })
        if (r.status === 401) return { ok: false, error: "", signedOut: true }
        if (r.status !== 200 || !r.body.countId) {
          return {
            ok: false,
            error: r.body.error ?? "That didn't save. Try again.",
            closed: r.body.closed === true,
            weekDone: r.body.weekDone === true,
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
            error: r.body.error ?? "That didn't finish. Try again.",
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
    }),
    [code, pass],
  )

  return (
    <main className="ct-root ckc ckb ckn" lang={lang}>
      <div className="ckc__col">
        <header className="ckb__band">
          <img src="/checks-logo.png" alt="Chris N Eddy's" />
          <span className="ckb__store">{storeName}</span>
          <div className="ckc__lang" role="group" aria-label="Language">
            <button type="button" aria-pressed={lang === "en"} onClick={() => pickLang("en")}>EN</button>
            <button type="button" aria-pressed={lang === "es"} onClick={() => pickLang("es")}>ES</button>
          </div>
        </header>

        {!who || !opened ? (
          <Pin
            code={code}
            t={t}
            notice={notice}
            onOk={(w, v) => {
              setNotice("")
              setWho(w)
              setOpened(v)
            }}
          />
        ) : (
          <CountFlow
            key={who.pass}
            t={t}
            firstName={who.firstName}
            initial={opened}
            api={api}
            onSignedOut={() => {
              setWho(null)
              setNotice(t.timedOut)
            }}
          />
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
  onOk: (w: Who, v: CrewCountView) => void
}) {
  const [digits, setDigits] = useState("")
  const [error, setError] = useState("")
  const [shake, setShake] = useState(false)
  const [busy, setBusy] = useState(false)

  const submit = async (pin: string) => {
    setBusy(true)
    setError("")
    try {
      const r = await post<{ pass?: string; firstName?: string; view?: CrewCountView }>(code, "pin", { pin })
      if (r.status !== 200 || !r.body.pass || !r.body.view) {
        // A PIN that doesn't open the count is said in the person's language.
        setError(r.status === 401 ? t.pinWrong : (r.body.error ?? "That didn't work. Try again."))
        setShake(true)
        setDigits("")
        window.setTimeout(() => setShake(false), 400)
        return
      }
      onOk({ pass: r.body.pass, firstName: r.body.firstName ?? "" }, r.body.view)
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
      <div className={`ckc__dots${shake ? " shake" : ""}`} aria-label={`${digits.length} of 4 digits entered`} role="status">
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

