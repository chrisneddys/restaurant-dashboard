"use client"

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import type { CrewCountItem, CrewCountView } from "@/lib/checks/count"

/**
 * The crew inventory count, one item per screen. A PIN the owner switched on
 * for inventory opens it. Each item shows its picture and the ways it is
 * counted, biggest first (cases, then what is inside, then loose), in the
 * units people count in. An open tub or tray steps by quarters.
 *
 * The count is blind: nothing here says how much the app expects. Every item
 * saves to the server the moment it is entered, so closing the page loses
 * nothing; opening the link again and entering the PIN picks the count up.
 * The pass lives in this page's memory only, like the daily check's.
 */

type Lang = "en" | "es"

const T = {
  en: {
    title: "Inventory count",
    enterPin: "Enter your PIN",
    pinHelp: "The same 4 digits you use for the store checks.",
    checking: "Checking…",
    offline: "No connection. Check your signal and try again.",
    del: "Delete",
    hi: (n: string) => `Hi ${n}. Count what is on the shelf.`,
    progress: (a: number, b: number) => `${a} of ${b} counted`,
    start: "Start counting",
    resume: "Keep counting",
    notYet: "Not counted",
    counted: "Counted",
    none: "None",
    holds: (s: string) => `holds ${s}`,
    howFull: "Open one? How full is it:",
    save: "Save and next",
    saveLast: "Save",
    noneBtn: "None on the shelf",
    skip: "Skip for now",
    back: "All items",
    saving: "Saving…",
    review: "Finish the count",
    left: (n: number) => (n === 1 ? "1 item not counted yet" : `${n} items not counted yet`),
    allIn: "Every item is counted.",
    finish: "Send the count",
    finishAnyway: "Send it anyway",
    goBack: "Count the rest",
    sending: "Sending…",
    done: "Count sent",
    doneSub: "Thank you. Your manager can see it now.",
    empty: "There is nothing on the count list yet. Ask your manager.",
    timedOut: "Your PIN has timed out. Enter it again.",
  },
  es: {
    title: "Conteo de inventario",
    enterPin: "Escribe tu PIN",
    pinHelp: "Los mismos 4 dígitos que usas para las listas de la tienda.",
    checking: "Revisando…",
    offline: "Sin conexión. Revisa tu señal e intenta otra vez.",
    del: "Borrar",
    hi: (n: string) => `Hola ${n}. Cuenta lo que hay en el estante.`,
    progress: (a: number, b: number) => `${a} de ${b} contados`,
    start: "Empezar a contar",
    resume: "Seguir contando",
    notYet: "Sin contar",
    counted: "Contado",
    none: "Nada",
    holds: (s: string) => `trae ${s}`,
    howFull: "¿Hay uno abierto? Qué tan lleno está:",
    save: "Guardar y seguir",
    saveLast: "Guardar",
    noneBtn: "No hay en el estante",
    skip: "Saltar por ahora",
    back: "Todos",
    saving: "Guardando…",
    review: "Terminar el conteo",
    left: (n: number) => (n === 1 ? "Falta 1 artículo por contar" : `Faltan ${n} artículos por contar`),
    allIn: "Todo está contado.",
    finish: "Enviar el conteo",
    finishAnyway: "Enviar de todos modos",
    goBack: "Contar lo que falta",
    sending: "Enviando…",
    done: "Conteo enviado",
    doneSub: "Gracias. Tu gerente ya lo puede ver.",
    empty: "Todavía no hay nada en la lista de conteo. Pregunta a tu gerente.",
    timedOut: "Tu PIN expiró. Escríbelo otra vez.",
  },
} as const
type Tx = (typeof T)[Lang]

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
type Screen = { kind: "list" } | { kind: "item"; idx: number } | { kind: "review" } | { kind: "done" }

const FRACTIONS = [
  { v: 0.25, label: "¼" },
  { v: 0.5, label: "½" },
  { v: 0.75, label: "¾" },
] as const

const fmt = (n: number) => String(Math.round(n * 100) / 100)

/** "2 Cases · 1.5 Trays", or the word for nothing. */
function summary(it: CrewCountItem, values: number[], t: Tx): string {
  const parts = it.boxes.flatMap((b, i) => ((values[i] ?? 0) > 0 ? [`${fmt(values[i])} ${b.label}`] : []))
  return parts.length ? parts.join(" · ") : t.none
}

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
  const t = T[lang]
  const [who, setWho] = useState<Who | null>(null)
  const [view, setView] = useState<CrewCountView | null>(null)
  const [saved, setSaved] = useState<Record<string, number[]>>({})
  const [countId, setCountId] = useState<string | null>(null)
  const [screen, setScreen] = useState<Screen>({ kind: "list" })

  const pickLang = (l: Lang) => {
    try {
      window.localStorage.setItem(LANG_KEY, l)
    } catch {
      // Private mode: the choice is not kept.
    }
    window.dispatchEvent(new Event(LANG_EVENT))
  }

  const signedIn = (w: Who, v: CrewCountView) => {
    setWho(w)
    setView(v)
    setCountId(v.countId)
    setSaved(Object.fromEntries(v.items.flatMap((i) => (i.values ? [[i.id, i.values]] : []))))
    setScreen({ kind: "list" })
  }
  const signedOut = () => {
    setWho(null)
    setScreen({ kind: "list" })
  }

  const items = view?.items ?? []
  const doneCount = items.filter((i) => saved[i.id]).length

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

        {!who || !view ? (
          <Pin code={code} t={t} onOk={signedIn} />
        ) : screen.kind === "done" ? (
          <div className="ckn__done ckn-rise">
            <span className="ckn__tick" aria-hidden="true">✓</span>
            <h1>{t.done}</h1>
            <p className="ckc__dim">{t.doneSub}</p>
          </div>
        ) : items.length === 0 ? (
          <p className="ckc__dim" style={{ textAlign: "center", marginTop: 24 }}>{t.empty}</p>
        ) : screen.kind === "item" ? (
          <ItemScreen
            key={items[screen.idx].id}
            code={code}
            t={t}
            pass={who.pass}
            item={items[screen.idx]}
            position={`${screen.idx + 1} / ${items.length}`}
            last={screen.idx === items.length - 1}
            initial={saved[items[screen.idx].id] ?? null}
            onBack={() => setScreen({ kind: "list" })}
            onTimedOut={signedOut}
            onSaved={(values, id) => {
              setSaved((s) => ({ ...s, [items[screen.idx].id]: values }))
              setCountId(id)
              next(screen.idx)
            }}
            onSkip={() => next(screen.idx)}
          />
        ) : screen.kind === "review" ? (
          <Review
            code={code}
            t={t}
            pass={who.pass}
            countId={countId}
            left={items.length - doneCount}
            onBack={() => setScreen({ kind: "list" })}
            onTimedOut={signedOut}
            onDone={() => setScreen({ kind: "done" })}
          />
        ) : (
          <List
            t={t}
            firstName={who.firstName}
            items={items}
            saved={saved}
            doneCount={doneCount}
            onOpen={(idx) => setScreen({ kind: "item", idx })}
            onReview={() => setScreen({ kind: "review" })}
          />
        )}
      </div>
    </main>
  )

  /** The next item not yet counted after this one; the list when there is none. */
  function next(from: number) {
    for (let i = from + 1; i < items.length; i++) {
      if (!saved[items[i].id]) return setScreen({ kind: "item", idx: i })
    }
    setScreen({ kind: "list" })
  }
}

function Pin({ code, t, onOk }: { code: string; t: Tx; onOk: (w: Who, v: CrewCountView) => void }) {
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
        setError(r.body.error ?? "That didn't work. Try again.")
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
      <div className="ckc__err" role="alert">{busy ? t.checking : error}</div>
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

function Photo({ item, big }: { item: CrewCountItem; big?: boolean }) {
  const cls = `ckn__photo${big ? " ckn__photo--big" : ""}`
  return item.photo ? (
    <img className={cls} src={item.photo} alt="" loading={big ? "eager" : "lazy"} />
  ) : (
    <span className={`${cls} ckn__photo--none`} aria-hidden="true">{item.name.slice(0, 1).toUpperCase()}</span>
  )
}

function List({
  t,
  firstName,
  items,
  saved,
  doneCount,
  onOpen,
  onReview,
}: {
  t: Tx
  firstName: string
  items: CrewCountItem[]
  saved: Record<string, number[]>
  doneCount: number
  onOpen: (idx: number) => void
  onReview: () => void
}) {
  const sections = useMemo(() => {
    const out: Array<{ area: string; label: string; rows: Array<{ item: CrewCountItem; idx: number }> }> = []
    items.forEach((item, idx) => {
      const lastSection = out[out.length - 1]
      if (lastSection && lastSection.area === item.area) lastSection.rows.push({ item, idx })
      else out.push({ area: item.area, label: item.areaLabel, rows: [{ item, idx }] })
    })
    return out
  }, [items])
  const firstOpen = items.findIndex((i) => !saved[i.id])
  const pct = items.length ? Math.round((doneCount / items.length) * 100) : 0

  return (
    <>
      <div className="ckn__intro">
        <h1>{t.title}</h1>
        <p className="ckc__dim">{t.hi(firstName)}</p>
        <div className="ckn__bar" role="progressbar" aria-valuemin={0} aria-valuemax={items.length} aria-valuenow={doneCount}>
          <i style={{ transform: `scaleX(${pct / 100})` }} />
        </div>
        <span className="ckn__mono">{t.progress(doneCount, items.length)}</span>
      </div>
      {firstOpen >= 0 && (
        <button type="button" className="ckc__btn" onClick={() => onOpen(firstOpen)}>
          {doneCount === 0 ? t.start : t.resume}
        </button>
      )}
      {sections.map((s) => (
        <section key={s.area} className="ckn__sec">
          <h2 className="ckn__sechead">{s.label}</h2>
          {s.rows.map(({ item, idx }, n) => {
            const v = saved[item.id]
            return (
              <button
                key={item.id}
                type="button"
                className={`ckn__row ckn-rise${v ? " done" : ""}`}
                style={{ animationDelay: `${Math.min(n, 8) * 36}ms` }}
                onClick={() => onOpen(idx)}
              >
                <Photo item={item} />
                <span className="ckn__rowtext">
                  <b>{item.name}</b>
                  <small>{v ? summary(item, v, t) : t.notYet}</small>
                </span>
                <span className="ckn__state" aria-label={v ? t.counted : t.notYet}>{v ? "✓" : "›"}</span>
              </button>
            )
          })}
        </section>
      ))}
      <div className="ckc__foot ckn__foot">
        <button type="button" className="ckc__btn" disabled={doneCount === 0} onClick={onReview}>
          {t.review}
        </button>
      </div>
    </>
  )
}

function ItemScreen({
  code,
  t,
  pass,
  item,
  position,
  last,
  initial,
  onBack,
  onSaved,
  onSkip,
  onTimedOut,
}: {
  code: string
  t: Tx
  pass: string
  item: CrewCountItem
  position: string
  last: boolean
  initial: number[] | null
  onBack: () => void
  onSaved: (values: number[], countId: string) => void
  onSkip: () => void
  onTimedOut: () => void
}) {
  // Each box is a whole number typed or stepped, plus a quarter picked from
  // the chips when the box is one judged by how full it is.
  const [whole, setWhole] = useState<string[]>(() =>
    item.boxes.map((b, i) => {
      const v = initial?.[i] ?? 0
      if (!v) return ""
      return b.quarters ? String(Math.floor(v)) : fmt(v)
    }),
  )
  const [frac, setFrac] = useState<number[]>(() =>
    item.boxes.map((b, i) => {
      const v = initial?.[i] ?? 0
      const f = Math.round((v - Math.floor(v)) * 4) / 4
      return b.quarters && f > 0 && f < 1 ? f : 0
    }),
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [bump, setBump] = useState<number | null>(null)
  const top = useRef<HTMLDivElement>(null)

  useEffect(() => {
    top.current?.scrollIntoView({ block: "start" })
  }, [])

  const numberAt = (i: number): number => {
    const n = Number((whole[i] ?? "").replace(",", "."))
    return (Number.isFinite(n) && n > 0 ? n : 0) + (frac[i] ?? 0)
  }
  const step = (i: number, d: number) => {
    setError("")
    setWhole((w) => {
      const cur = Number((w[i] ?? "").replace(",", "."))
      const base = Number.isFinite(cur) && cur > 0 ? cur : 0
      const out = [...w]
      out[i] = String(Math.max(0, Math.floor(base) + d))
      return out
    })
    setBump(i)
    window.setTimeout(() => setBump((b) => (b === i ? null : b)), 160)
  }

  const send = async (values: number[]) => {
    setBusy(true)
    setError("")
    try {
      const r = await post<{ ok?: boolean; countId?: string }>(code, "save", { pass, countItemId: item.id, values })
      if (r.status === 401) return onTimedOut()
      if (r.status !== 200 || !r.body.countId) return setError(r.body.error ?? "That didn't save. Try again.")
      onSaved(values, r.body.countId)
    } catch {
      setError(t.offline)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <div ref={top} className="ckn__itemhead">
        <button type="button" className="ckc__btn ckc__btn--ghost ckb__back" onClick={onBack}>‹ {t.back}</button>
        <span className="ckn__mono">{position}</span>
      </div>
      <div className="ckn__hero ckn-rise">
        <Photo item={item} big />
        <div>
          <span className="ckn__mono">{item.areaLabel}</span>
          <h1>{item.name}</h1>
        </div>
      </div>
      {item.boxes.map((b, i) => (
        <div key={b.label} className="ckn__box ckn-rise" style={{ animationDelay: `${(i + 1) * 36}ms` }}>
          <div className="ckn__boxhead">
            <b>{b.label}</b>
            {b.holds && <small>{t.holds(b.holds)}</small>}
          </div>
          <div className="ckn__stepper">
            <button type="button" aria-label={`− ${b.label}`} onClick={() => step(i, -1)}>−</button>
            <input
              className={bump === i ? "bump" : ""}
              inputMode="decimal"
              aria-label={b.label}
              placeholder="0"
              value={whole[i] ?? ""}
              onChange={(e) => {
                const raw = e.target.value.replace(/[^\d.,]/g, "").slice(0, 7)
                setError("")
                setWhole((w) => w.map((x, j) => (j === i ? raw : x)))
              }}
            />
            <button type="button" aria-label={`+ ${b.label}`} onClick={() => step(i, 1)}>+</button>
          </div>
          {b.quarters && (
            <div className="ckn__chips">
              <span>{t.howFull}</span>
              <div role="group" aria-label={t.howFull}>
                {FRACTIONS.map((f) => (
                  <button
                    key={f.v}
                    type="button"
                    aria-pressed={frac[i] === f.v}
                    onClick={() => setFrac((fr) => fr.map((x, j) => (j === i ? (x === f.v ? 0 : f.v) : x)))}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      ))}
      <div className="ckc__err" role="alert">{busy ? t.saving : error}</div>
      <div className="ckc__foot ckn__foot">
        <button type="button" className="ckc__btn" disabled={busy} onClick={() => void send(item.boxes.map((_, i) => numberAt(i)))}>
          {last ? t.saveLast : t.save}
        </button>
        <div className="ckn__two">
          <button type="button" className="ckc__btn ckc__btn--ghost" disabled={busy} onClick={() => void send(item.boxes.map(() => 0))}>
            {t.noneBtn}
          </button>
          <button type="button" className="ckc__btn ckc__btn--ghost" disabled={busy} onClick={onSkip}>
            {t.skip}
          </button>
        </div>
      </div>
    </>
  )
}

function Review({
  code,
  t,
  pass,
  countId,
  left,
  onBack,
  onDone,
  onTimedOut,
}: {
  code: string
  t: Tx
  pass: string
  countId: string | null
  left: number
  onBack: () => void
  onDone: () => void
  onTimedOut: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const finish = async () => {
    if (!countId) return
    setBusy(true)
    setError("")
    try {
      const r = await post<{ ok?: boolean }>(code, "finish", { pass, countId })
      if (r.status === 401) return onTimedOut()
      if (r.status !== 200) return setError(r.body.error ?? "That didn't finish. Try again.")
      onDone()
    } catch {
      setError(t.offline)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="ckn__review ckn-rise">
      <h1>{t.review}</h1>
      <p className={left > 0 ? "ckb__alldone ckb__alldone--warn" : "ckb__alldone"}>{left > 0 ? t.left(left) : t.allIn}</p>
      <div className="ckc__err" role="alert">{busy ? t.sending : error}</div>
      {left > 0 && (
        <button type="button" className="ckc__btn" disabled={busy} onClick={onBack}>{t.goBack}</button>
      )}
      <button
        type="button"
        className={left > 0 ? "ckc__btn ckc__btn--ghost" : "ckc__btn"}
        disabled={busy || !countId}
        onClick={() => void finish()}
      >
        {left > 0 ? t.finishAnyway : t.finish}
      </button>
      {left === 0 && (
        <button type="button" className="ckc__btn ckc__btn--ghost" disabled={busy} onClick={onBack}>‹ {t.back}</button>
      )}
    </div>
  )
}
