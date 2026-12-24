import { useEffect, useEffectEvent, useState, type FormEvent } from "react"
import { saidIn, type Lang, type Tx } from "./crew-strings"
import { Icon } from "./crew-bits"

export type Who = { pass: string; name: string; firstName: string; startedAt: number; kind?: string }

export function Pin({
  code,
  t,
  lang,
  kind,
  onOk,
}: {
  code: string
  t: Tx
  lang: Lang
  kind: string
  /** Opens the check. The dots stay green until it is ready. */
  onOk: (w: Who) => Promise<void>
}) {
  const [digits, setDigits] = useState("")
  const [error, setError] = useState("")
  const [shake, setShake] = useState(false)
  const [state, setState] = useState<"typing" | "checking" | "ok">("typing")
  const [forgot, setForgot] = useState(false)

  const submit = async (pin: string) => {
    setState("checking")
    setError("")
    let who: Who | null = null
    try {
      const res = await fetch(`/api/checks/${encodeURIComponent(code)}/pin`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pin, kind }),
      })
      const body = await res.json().catch(() => ({}))
      if (res.ok) who = body as Who
      else {
        setError(body.error ?? t.offline)
        setShake(true)
      }
    } catch {
      setError(t.offline)
    }
    if (who) {
      setState("ok")
      await onOk(who)
      return
    }
    setDigits("")
    setState("typing")
  }

  // The fourth digit sends the PIN. Sent from here, never from inside a
  // state updater: React may run an updater twice, and that was two requests.
  const press = (d: string) => {
    if (state !== "typing" || digits.length >= 4) return
    setError("")
    setShake(false)
    const next = digits + d
    setDigits(next)
    if (next.length === 4) void submit(next)
  }
  const erase = () => {
    if (state === "typing") setDigits((c) => c.slice(0, -1))
  }

  const onKey = useEffectEvent((e: KeyboardEvent) => {
    if (forgot) return
    if (/^\d$/.test(e.key)) press(e.key)
    else if (e.key === "Backspace") erase()
  })
  useEffect(() => {
    const key = (e: KeyboardEvent) => onKey(e)
    window.addEventListener("keydown", key)
    return () => window.removeEventListener("keydown", key)
  }, [])

  if (forgot) return <ForgotPin code={code} t={t} onBack={() => setForgot(false)} />

  return (
    <div className="crw__pad crw__pin crw__in">
      <h1 className="crw__disp">{t.enterPin}</h1>
      <p className="crw__mut">{t.pinHelp}</p>
      <div className={`crw__dots${shake ? " err" : ""}${state === "ok" ? " ok" : ""}`} aria-label={lang === "es" ? `${digits.length} de 4 dígitos` : `${digits.length} of 4 digits entered`} role="status">
        {[0, 1, 2, 3].map((i) => (
          <i key={i} className={i < digits.length ? "f" : ""} />
        ))}
      </div>
      <div className="crw__err" role="alert">
        {state === "typing" ? saidIn(error, lang) : t.checking}
      </div>
      <div className="crw__keys">
        {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => (
          <button key={d} type="button" onClick={() => press(d)} aria-label={d}>
            {d}
          </button>
        ))}
        <button type="button" className="x" onClick={() => setForgot(true)}>
          {t.forgot}
        </button>
        <button type="button" onClick={() => press("0")} aria-label="0">
          0
        </button>
        <button type="button" className="x" onClick={erase}>
          {t.del}
        </button>
      </div>
    </div>
  )
}

/**
 * "Forgot my PIN?": crew type the phone number Harri has for them and the
 * PIN goes to their own email (route `forgot-pin`). The PIN is never shown
 * here, so knowing a coworker's number does not reveal their PIN.
 */
function ForgotPin({ code, t, onBack }: { code: string; t: Tx; onBack: () => void }) {
  const [phone, setPhone] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [sentTo, setSentTo] = useState<string | null>(null)
  const [locked, setLocked] = useState(false)

  const send = async (e: FormEvent) => {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    setError("")
    try {
      const res = await fetch(`/api/checks/${encodeURIComponent(code)}/forgot-pin`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone }),
      })
      const body = (await res.json().catch(() => ({}))) as { email?: string; reason?: string; error?: string }
      if (res.ok && body.email) setSentTo(body.email)
      else {
        if (body.reason === "locked") setLocked(true)
        setError((body.reason && t.forgotErr[body.reason]) || body.error || t.offline)
      }
    } catch {
      setError(t.offline)
    }
    setBusy(false)
  }

  if (sentTo) {
    return (
      <div className="crw__pad crw__forgot crw__in">
        <div role="status">
          <h1 className="crw__disp">{t.sentTitle}</h1>
          <p className="crw__lead">{t.sentLead(sentTo)}</p>
        </div>
        <button type="button" className="crw__btn" onClick={onBack}>
          {t.backToPin}
        </button>
      </div>
    )
  }

  return (
    <form className="crw__pad crw__forgot crw__in" onSubmit={send}>
      <h1 className="crw__disp">{t.forgotTitle}</h1>
      <p className="crw__mut">{t.forgotLead}</p>
      <label>
        <span>{t.phoneLabel}</span>
        <input
          className="crw__field"
          type="tel"
          inputMode="tel"
          autoComplete="tel-national"
          placeholder="(818) 555-0147"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          disabled={locked}
          aria-invalid={error ? true : undefined}
        />
      </label>
      <div className="crw__err" role="alert">
        {error}
      </div>
      <button type="submit" className="crw__btn" disabled={busy || locked || phone.replace(/\D/g, "").length < 10}>
        {busy ? t.sending : t.sendPin}
      </button>
      <button type="button" className="crw__btn q" onClick={onBack}>
        <Icon name="back" size={18} /> {t.backToPin}
      </button>
    </form>
  )
}
