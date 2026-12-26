"use client"

import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react"

/**
 * The crew's PIN screen, the whole of it: the top bar, the four dots and the
 * number pad docked at the bottom under the thumb. Both crew sign-ins (the
 * store check and the inventory) draw this one, so they cannot drift apart.
 *
 * It owns what is typed and how the dots answer. Asking the server is the
 * caller's: `onPin` gets the four digits and says what came of them. The two
 * pages import pin-pad.css themselves, so tests can render this without it.
 */

const WORDS = {
  en: { title: "Your PIN", back: "Back", del: "Delete", checking: "Checking…", digits: (n: number) => `${n} of 4 digits entered` },
  es: { title: "Tu PIN", back: "Volver", del: "Borrar", checking: "Revisando…", digits: (n: number) => `${n} de 4 dígitos escritos` },
}

/** What to do once the dots have turned green, or why the PIN did not go through. Only a refusal shakes. */
export type PinAnswer = (() => unknown) | "refused" | "offline"

const Glyph = ({ d }: { d: string }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={d} />
  </svg>
)

/** One small hop of the green dots, so the yes is seen before the screen changes. */
async function hop(dots: HTMLElement | null) {
  if (!dots?.animate || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return
  await dots.animate([{ transform: "none" }, { transform: "scale(1.2)" }, { transform: "none" }], { duration: 260, easing: "ease-out" }).finished.catch(() => {})
}

/** The bar over the pad: Back where there is somewhere to go, the logo where there is not. */
export function PinTop({ lang, langSwitch, onBack }: { lang: keyof typeof WORDS; langSwitch: ReactNode; onBack?: () => void }) {
  return (
    <header className="cpin__top">
      {onBack ? (
        <button type="button" className="cpin__back" onClick={onBack}>
          <Glyph d="M15 5l-7 7 7 7" />
          {WORDS[lang].back}
        </button>
      ) : (
        <img src="/checks-logo.png" alt="Chris N Eddy's" />
      )}
      {langSwitch}
    </header>
  )
}

export function PinPad({
  lang,
  langSwitch,
  what,
  store,
  help,
  message,
  forgot,
  onBack,
  onForgot,
  onType,
  onPin,
}: {
  lang: keyof typeof WORDS
  langSwitch: ReactNode
  /** What the PIN opens, and where: "Inventory" · "Van Nuys". */
  what: string
  store: string
  help: string
  /** Why the last PIN did not go through, or anything else to say under the dots. */
  message: string
  forgot?: string
  onBack?: () => void
  onForgot?: () => void
  /** A digit went in: the last message is old. */
  onType: () => void
  onPin: (pin: string) => Promise<PinAnswer>
}) {
  const w = WORDS[lang]
  const [digits, setDigits] = useState("")
  const [state, setState] = useState<"typing" | "checking" | "ok" | "refused">("typing")
  const dots = useRef<HTMLDivElement>(null)
  const busy = state === "checking" || state === "ok"

  const submit = async (pin: string) => {
    setState("checking")
    const answer = await onPin(pin)
    if (typeof answer === "function") {
      setState("ok")
      navigator.vibrate?.(12)
      await hop(dots.current)
      await answer()
      return
    }
    setDigits("")
    setState(answer === "refused" ? "refused" : "typing")
    if (answer === "refused") navigator.vibrate?.([20, 40, 20])
  }

  // The fourth digit sends the PIN. Sent from here, never from inside a
  // state updater: React may run an updater twice, and that was two requests.
  const press = (d: string) => {
    if (busy || digits.length >= 4) return
    navigator.vibrate?.(6)
    onType()
    setState("typing")
    const next = digits + d
    setDigits(next)
    if (next.length === 4) void submit(next)
  }
  const erase = () => {
    if (!busy) setDigits((c) => c.slice(0, -1))
  }

  const onKey = useEffectEvent((e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return
    if (/^\d$/.test(e.key)) press(e.key)
    else if (e.key === "Backspace") erase()
  })
  useEffect(() => {
    const key = (e: KeyboardEvent) => onKey(e)
    window.addEventListener("keydown", key)
    return () => window.removeEventListener("keydown", key)
  }, [])

  const digit = (d: string) => (
    <button key={d} type="button" onClick={() => press(d)}>
      {d}
    </button>
  )

  return (
    <div className="cpin">
      <div className="cpin__col">
        <PinTop lang={lang} langSwitch={langSwitch} onBack={onBack} />
        <div className="cpin__say">
          <p className="cpin__where">
            <b>{what}</b> · {store}
          </p>
          <h1>{w.title}</h1>
          <p className="cpin__help">{help}</p>
          <div className="cpin__dots" ref={dots} data-state={state} role="status" aria-label={w.digits(digits.length)}>
            {[0, 1, 2, 3].map((i) => (
              <i key={i} data-on={i < digits.length || undefined} />
            ))}
          </div>
          <p className="cpin__msg" role="alert" data-busy={busy || undefined}>
            {busy ? w.checking : message}
          </p>
        </div>
        <div className="cpin__keys">
          {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map(digit)}
          {forgot ? (
            <button type="button" className="cpin__t" onClick={onForgot}>
              {forgot}
            </button>
          ) : (
            <span />
          )}
          {digit("0")}
          <button type="button" className="cpin__t" onClick={erase} aria-label={w.del}>
            <Glyph d="M9 5h11v14H9l-6-7zM12.5 9.5l5 5M17.5 9.5l-5 5" />
          </button>
        </div>
      </div>
    </div>
  )
}
