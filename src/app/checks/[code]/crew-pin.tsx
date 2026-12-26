import { useState, type FormEvent } from "react"
import { PinPad, PinTop, type PinAnswer } from "@/components/crew-pin/pin-pad"
import { saidIn, setLang, type Lang, type Tx } from "./crew-strings"
import { Icon, LangToggle } from "./crew-bits"

export type Who = { pass: string; name: string; firstName: string; startedAt: number; kind?: string }

export function Pin({
  code,
  t,
  lang,
  kind,
  what,
  store,
  onBack,
  onOk,
}: {
  code: string
  t: Tx
  lang: Lang
  kind: string
  /** The check's own name and the store's, said over the dots. */
  what: string
  store: string
  onBack: () => void
  /** Opens the check. The dots stay green until it is ready. */
  onOk: (w: Who) => Promise<void>
}) {
  const [error, setError] = useState("")
  const [forgot, setForgot] = useState(false)
  const langSwitch = <LangToggle lang={lang} setLang={setLang} />

  const ask = async (pin: string): Promise<PinAnswer> => {
    try {
      const res = await fetch(`/api/checks/${encodeURIComponent(code)}/pin`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pin, kind }),
      })
      const body = await res.json().catch(() => ({}))
      if (res.ok) return () => onOk(body as Who)
      setError(body.error ?? t.offline)
      return "refused"
    } catch {
      setError(t.offline)
      return "offline"
    }
  }

  if (forgot) {
    return (
      <>
        <PinTop lang={lang} langSwitch={langSwitch} onBack={() => setForgot(false)} />
        <ForgotPin code={code} t={t} onBack={() => setForgot(false)} />
      </>
    )
  }
  return (
    <PinPad
      {...{ lang, langSwitch, what, store, onBack }}
      help={t.pinHelp}
      message={saidIn(error, lang)}
      forgot={t.forgot}
      onForgot={() => setForgot(true)}
      onType={() => setError("")}
      onPin={ask}
    />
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
