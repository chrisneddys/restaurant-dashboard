"use client"

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import type { CrewCountItem, CrewCountView } from "@/lib/checks/count-view"

/**
 * The inventory count, one item per screen: the list with a picture per item,
 * the item with a box per way it is counted (cases, then what is inside, then
 * loose), a review, and "sent". An open tub or tray steps by quarters.
 *
 * It does not know who is counting. The crew page (`/checks/<code>/count`,
 * a PIN pass and fetch) and the owner's Inventory page (a signed-in owner and
 * server actions) each hand it an `api` of three calls, so both count on the
 * same screen and a number means the same thing on both.
 *
 * Every item saves the moment it is entered. Coming back to the list asks the
 * server what is saved, so two people counting one store see each other's
 * work, and a count that was sent from another phone is noticed here.
 */

export type Lang = "en" | "es"

export const COUNT_TEXT = {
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
    doneOwner: "This count is now the starting point for next week.",
    hiOwner: "Count what is on the shelf.",
    empty: "There is nothing on the count list yet. Ask your manager.",
    timedOut: "Your PIN has timed out. Enter it again.",
    closed: "This count was already sent.",
    weekDone: "This week's count is in",
    weekDoneBy: (who: string, day: string) => `Counted by ${who} on ${day}.`,
    weekDoneOn: (day: string) => `Counted on ${day}.`,
    weekNext: "One count a week for each store. The next count opens Monday.",
    emptyOwner: "There is nothing on the count list yet.",
    needNumber: "Enter how many, or tap None on the shelf.",
    badNumber: "That isn't a number. Check what you typed.",
    signOut: "Sign out",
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
    doneOwner: "Este conteo es ahora el punto de partida de la próxima semana.",
    hiOwner: "Cuenta lo que hay en el estante.",
    empty: "Todavía no hay nada en la lista de conteo. Pregunta a tu gerente.",
    timedOut: "Tu PIN expiró. Escríbelo otra vez.",
    closed: "Este conteo ya se envió.",
    weekDone: "El conteo de esta semana ya está hecho",
    weekDoneBy: (who: string, day: string) => `Lo contó ${who} el ${day}.`,
    weekDoneOn: (day: string) => `Se contó el ${day}.`,
    weekNext: "Un conteo por semana en cada tienda. El próximo abre el lunes.",
    emptyOwner: "Todavía no hay nada en la lista de conteo.",
    needNumber: "Escribe cuántos hay, o toca No hay en el estante.",
    badNumber: "Eso no es un número. Revisa lo que escribiste.",
    signOut: "Salir",
  },
} as const
export type CountText = (typeof COUNT_TEXT)[Lang]
type Tx = CountText


export type CountSaveResult =
  | { ok: true; countId: string }
  | { ok: false; error: string; closed?: boolean; weekDone?: boolean; signedOut?: boolean }
export type CountFinishResult =
  | { ok: true }
  | { ok: false; error: string; closed?: boolean; weekDone?: boolean; signedOut?: boolean }

/** The three calls the count needs. `null` from `refresh` means "couldn't reach the server". */
export type CountApi = {
  save: (input: { countId: string | null; countItemId: string; values: number[] }) => Promise<CountSaveResult>
  finish: (countId: string) => Promise<CountFinishResult>
  refresh: () => Promise<CrewCountView | "signed-out" | null>
}

type Screen = { kind: "list" } | { kind: "item"; idx: number } | { kind: "review" } | { kind: "done" }

const FRACTIONS = [
  { v: 0.25, label: "¼" },
  { v: 0.5, label: "½" },
  { v: 0.75, label: "¾" },
] as const

const fmt = (n: number) => String(Math.round(n * 100) / 100)

/**
 * What was typed in one box, as a number. `null` for an empty box, `NaN` for
 * text that is not a number. The input itself only lets through digits and
 * one decimal point (`cleanTyped`), so NaN is a lone "." and little else.
 */
export function parseTyped(raw: string | undefined): number | null {
  const s = (raw ?? "").trim()
  if (s === "") return null
  return /^\d*\.?\d*$/.test(s) && /\d/.test(s) ? Number(s) : NaN
}

/**
 * Keeps typing to something countable. A box counted in quarters takes whole
 * numbers only (the part-full one is the chips' job, so "1.5" plus ½ cannot
 * become 2). Any other box takes one decimal point; a comma is read as one.
 */
export function cleanTyped(raw: string, wholeOnly: boolean): string {
  // Stop at the first point or comma: "1.5" is 1 here, never 15.
  if (wholeOnly) return raw.split(/[.,]/)[0].replace(/\D/g, "").slice(0, 6)
  const s = raw.replace(/,/g, ".").replace(/[^\d.]/g, "")
  const dot = s.indexOf(".")
  return (dot < 0 ? s : s.slice(0, dot + 1) + s.slice(dot + 1).replace(/\./g, "")).slice(0, 8)
}

/** A saved number as the whole part and the quarter a quarters box shows: 1.75 is 1 and ¾, 1.9 is 2. */
export function splitQuarters(v: number): { whole: number; frac: number } {
  const q = Math.round(v * 4) / 4
  const whole = Math.floor(q)
  return { whole, frac: q - whole }
}

/** "2 Cases · 1.5 Trays", or the word for nothing. */
function summary(it: CrewCountItem, values: number[], t: Tx): string {
  const parts = it.boxes.flatMap((b, i) => ((values[i] ?? 0) > 0 ? [`${fmt(values[i])} ${b.label}`] : []))
  return parts.length ? parts.join(" · ") : t.none
}

export function CountFlow({
  t,
  firstName,
  initial,
  api,
  doneExtra,
  emptyExtra,
  onSignedOut,
}: {
  t: Tx
  firstName: string
  initial: CrewCountView
  api: CountApi
  /** Shown under "Count sent": where an owner goes next. */
  doneExtra?: ReactNode
  /** Shown when the count list is empty: an owner's way to set it up. */
  emptyExtra?: ReactNode
  /** The pass or session no longer works; the caller shows its own sign-in. */
  onSignedOut: () => void
}) {
  const [items, setItems] = useState(initial.items)
  const [saved, setSaved] = useState<Record<string, number[]>>(() => savedOf(initial))
  const [countId, setCountId] = useState<string | null>(initial.countId)
  const [screen, setScreen] = useState<Screen>({ kind: "list" })
  const [notice, setNotice] = useState("")
  const [weekDone, setWeekDone] = useState(initial.weekDone ?? null)
  const held = useRef(initial.countId)

  /** What the server holds becomes what this phone shows. */
  const take = (v: CrewCountView) => {
    // The count this phone was saving into is gone and nothing else is open:
    // it was sent from somewhere else.
    if (held.current && v.countId !== held.current) setNotice(t.closed)
    held.current = v.countId
    setWeekDone(v.weekDone ?? null)
    setItems(v.items)
    setSaved(savedOf(v))
    setCountId(v.countId)
  }
  const refresh = async () => {
    const v = await api.refresh().catch(() => null)
    if (v === "signed-out") return onSignedOut()
    if (v) take(v)
  }
  const toList = () => {
    setScreen({ kind: "list" })
    void refresh()
  }

  const doneCount = items.filter((i) => saved[i.id]).length

  /** The next item not yet counted after this one; the list when there is none. */
  const next = (from: number, justSaved?: string) => {
    for (let i = from + 1; i < items.length; i++) {
      if (!saved[items[i].id] && items[i].id !== justSaved) return setScreen({ kind: "item", idx: i })
    }
    toList()
  }

  if (screen.kind === "done") {
    return (
      <div className="ckn__done ckn-rise">
        <span className="ckn__tick" aria-hidden="true">✓</span>
        <h1>{t.done}</h1>
        <p className="ckc__dim">{doneExtra ? t.doneOwner : t.doneSub}</p>
        {doneExtra}
      </div>
    )
  }
  // One count a week: with this week's in, there is nothing to count.
  if (weekDone) {
    return (
      <div className="ckn__done ckn-rise">
        <span className="ckn__tick" aria-hidden="true">✓</span>
        <h1>{t.weekDone}</h1>
        <p className="ckc__dim">{weekDone.by ? t.weekDoneBy(weekDone.by, weekDone.day) : t.weekDoneOn(weekDone.day)}</p>
        <p className="ckc__dim">{t.weekNext}</p>
        {doneExtra}
      </div>
    )
  }
  if (items.length === 0) {
    return (
      <div className="ckn__done">
        <p className="ckc__dim">{emptyExtra ? t.emptyOwner : t.empty}</p>
        {emptyExtra}
      </div>
    )
  }
  if (screen.kind === "item" && items[screen.idx]) {
    const item = items[screen.idx]
    const idx = screen.idx
    return (
      <ItemScreen
        key={item.id}
        t={t}
        api={api}
        countId={countId}
        item={item}
        position={`${idx + 1} / ${items.length}`}
        last={idx === items.length - 1}
        initial={saved[item.id] ?? null}
        onBack={toList}
        onSignedOut={onSignedOut}
        onClosed={() => {
          setNotice(t.closed)
          held.current = null
          setCountId(null)
          setSaved({})
          toList()
        }}
        onSaved={(values, id) => {
          setNotice("")
          setSaved((s) => ({ ...s, [item.id]: values }))
          held.current = id
          setCountId(id)
          next(idx, item.id)
        }}
        onSkip={() => next(idx)}
      />
    )
  }
  if (screen.kind === "review") {
    return (
      <Review
        t={t}
        api={api}
        countId={countId}
        left={items.length - doneCount}
        onBack={toList}
        onSignedOut={onSignedOut}
        onClosed={() => {
          setNotice(t.closed)
          held.current = null
          toList()
        }}
        onDone={() => setScreen({ kind: "done" })}
      />
    )
  }
  return (
    <List
      t={t}
      firstName={firstName}
      notice={notice}
      items={items}
      saved={saved}
      doneCount={doneCount}
      onOpen={(idx) => setScreen({ kind: "item", idx })}
      onReview={() => {
        setScreen({ kind: "review" })
        void refresh()
      }}
    />
  )
}

function savedOf(v: CrewCountView): Record<string, number[]> {
  return Object.fromEntries(v.items.flatMap((i) => (i.values ? [[i.id, i.values]] : [])))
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
  notice,
  items,
  saved,
  doneCount,
  onOpen,
  onReview,
}: {
  t: Tx
  firstName: string
  notice: string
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
        <p className="ckc__dim">{firstName ? t.hi(firstName) : t.hiOwner}</p>
        <div
          className="ckn__bar"
          role="progressbar"
          aria-label={t.progress(doneCount, items.length)}
          aria-valuemin={0}
          aria-valuemax={items.length}
          aria-valuenow={doneCount}
        >
          <i style={{ transform: `scaleX(${pct / 100})` }} />
        </div>
        <span className="ckn__mono">{t.progress(doneCount, items.length)}</span>
      </div>
      {notice && <p className="ckb__alldone ckb__alldone--warn" role="status">{notice}</p>}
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
                <span className="ckn__state" aria-hidden="true">{v ? "✓" : "›"}</span>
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
  t,
  api,
  countId,
  item,
  position,
  last,
  initial,
  onBack,
  onSaved,
  onSkip,
  onSignedOut,
  onClosed,
}: {
  t: Tx
  api: CountApi
  countId: string | null
  item: CrewCountItem
  position: string
  last: boolean
  initial: number[] | null
  onBack: () => void
  onSaved: (values: number[], countId: string) => void
  onSkip: () => void
  onSignedOut: () => void
  onClosed: () => void
}) {
  // Each box is a number typed or stepped. A box judged by how full it is
  // takes a whole number, plus a quarter picked from the chips.
  const [typed, setTyped] = useState<string[]>(() =>
    item.boxes.map((b, i) => {
      const v = initial?.[i] ?? 0
      if (!v) return ""
      return b.quarters ? fmt(splitQuarters(v).whole) : fmt(v)
    }),
  )
  const [frac, setFrac] = useState<number[]>(() =>
    item.boxes.map((b, i) => (b.quarters ? splitQuarters(initial?.[i] ?? 0).frac : 0)),
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [bump, setBump] = useState<number | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const top = useRef<HTMLDivElement>(null)

  // A new screen: start at its top, and tell a screen reader which item it is.
  useEffect(() => {
    heading.current?.focus({ preventScroll: true })
    // The crew page scrolls the window and keeps its red band at the top.
    // Inside the dashboard something else scrolls, so there the item's own
    // top is brought into view.
    if (top.current?.closest(".ckn--owner")) top.current.scrollIntoView?.({ block: "start" })
    else window.scrollTo({ top: 0 })
  }, [])

  const step = (i: number, d: number) => {
    setError("")
    setTyped((w) => {
      const cur = parseTyped(w[i])
      const base = cur == null || Number.isNaN(cur) ? 0 : cur
      // − from 2.5 is 2, + from 2.5 is 3: a step lands on a whole number.
      const stepped = d > 0 ? Math.floor(base) + 1 : Math.ceil(base) - 1
      return w.map((x, j) => (j === i ? String(Math.max(0, stepped)) : x))
    })
    setBump(i)
    window.setTimeout(() => setBump((b) => (b === i ? null : b)), 160)
  }

  const send = async (values: number[]) => {
    setBusy(true)
    setError("")
    try {
      const r = await api.save({ countId, countItemId: item.id, values })
      if (r.ok) return onSaved(values, r.countId)
      if (r.signedOut) return onSignedOut()
      if (r.closed || r.weekDone) return onClosed()
      setError(r.error)
    } catch {
      setError(t.offline)
    } finally {
      setBusy(false)
    }
  }

  const save = () => {
    const parsed = typed.map(parseTyped)
    if (parsed.some((n) => Number.isNaN(n))) return setError(t.badNumber)
    // An untouched screen is not a count of zero: that is what "None on the
    // shelf" is for, and it has to be a choice.
    if (parsed.every((n) => n == null) && frac.every((f) => !f)) return setError(t.needNumber)
    void send(item.boxes.map((_, i) => (parsed[i] ?? 0) + (frac[i] ?? 0)))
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
          <h1 ref={heading} tabIndex={-1}>{item.name}</h1>
        </div>
      </div>
      {item.boxes.map((b, i) => (
        <div key={i} className="ckn__box ckn-rise" style={{ animationDelay: `${(i + 1) * 36}ms` }}>
          <div className="ckn__boxhead">
            <b>{b.label}</b>
            {b.holds && <small>{t.holds(b.holds)}</small>}
          </div>
          <div className="ckn__stepper">
            <button type="button" aria-label={`− ${b.label}`} onClick={() => step(i, -1)}>−</button>
            <input
              className={bump === i ? "bump" : ""}
              inputMode={b.quarters ? "numeric" : "decimal"}
              aria-label={b.label}
              placeholder="0"
              value={typed[i] ?? ""}
              onChange={(e) => {
                const raw = cleanTyped(e.target.value, b.quarters)
                setError("")
                setTyped((w) => w.map((x, j) => (j === i ? raw : x)))
              }}
            />
            <button type="button" aria-label={`+ ${b.label}`} onClick={() => step(i, 1)}>+</button>
          </div>
          {b.quarters && (
            <div className="ckn__chips">
              <span>{t.howFull}</span>
              <div role="group" aria-label={`${b.label}: ${t.howFull}`}>
                {FRACTIONS.map((f) => (
                  <button
                    key={f.v}
                    type="button"
                    aria-pressed={frac[i] === f.v}
                    onClick={() => {
                      setError("")
                      setFrac((fr) => fr.map((x, j) => (j === i ? (x === f.v ? 0 : f.v) : x)))
                    }}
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
        <button type="button" className="ckc__btn" disabled={busy} onClick={save}>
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
  t,
  api,
  countId,
  left,
  onBack,
  onDone,
  onSignedOut,
  onClosed,
}: {
  t: Tx
  api: CountApi
  countId: string | null
  left: number
  onBack: () => void
  onDone: () => void
  onSignedOut: () => void
  onClosed: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const finish = async () => {
    if (!countId) return
    setBusy(true)
    setError("")
    try {
      const r = await api.finish(countId)
      if (r.ok) return onDone()
      if (r.signedOut) return onSignedOut()
      if (r.closed || r.weekDone) return onClosed()
      setError(r.error)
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
