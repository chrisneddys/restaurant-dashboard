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
    pinWrong: "That PIN doesn't open the inventory count. Check it, or ask your manager.",
    whichStore: "Which store are you counting?",
    changeStore: (store: string) => `${store} · change store`,
    noneAgain: "Tap again to save 0 for this item",
    bigNumber: (what: string) => `${what} is a lot. If that's right, press Save again.`,
    missing: "Not counted yet:",
    andMore: (n: number) => `and ${n} more`,
    finishAgain: (n: number) => (n === 1 ? "Tap again to send without 1 item" : `Tap again to send without ${n} items`),
    lockNote: "Once it is sent, this store's count is closed for the week.",
    total: "That is",
    areas: { frozen: "Frozen", fridge: "Refrigeration", dry: "Dry storage", drinks: "Drinks", packaging: "Packaging", cleaning: "Cleaning & paper" } as Record<string, string>,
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
    pinWrong: "Ese PIN no abre el conteo de inventario. Revísalo, o pregunta a tu gerente.",
    whichStore: "¿Qué tienda estás contando?",
    changeStore: (store: string) => `${store} · cambiar tienda`,
    noneAgain: "Toca otra vez para guardar 0",
    bigNumber: (what: string) => `${what} es mucho. Si está bien, toca Guardar otra vez.`,
    missing: "Falta contar:",
    andMore: (n: number) => `y ${n} más`,
    finishAgain: (n: number) => (n === 1 ? "Toca otra vez para enviar sin 1 artículo" : `Toca otra vez para enviar sin ${n} artículos`),
    lockNote: "Al enviarlo, el conteo de esta tienda se cierra por la semana.",
    total: "Son",
    areas: { frozen: "Congelador", fridge: "Refrigerador", dry: "Bodega seca", drinks: "Bebidas", packaging: "Empaques", cleaning: "Limpieza y papel" } as Record<string, string>,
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

/** "1 Case", "2 Cases", "1 Box": the owner's plural label, made singular for exactly one. */
export function unitWord(label: string, n: number): string {
  if (n !== 1 || /\s/.test(label.trim())) return label
  if (/(ches|shes|xes|sses)$/i.test(label)) return label.slice(0, -2)
  return /[^s]s$/i.test(label) ? label.slice(0, -1) : label
}

/** 2.75 as "2¾": how a part-full box is said out loud. */
export function sayQuarters(n: number): string {
  const { whole, frac } = splitQuarters(n)
  const mark = frac === 0.25 ? "¼" : frac === 0.5 ? "½" : frac === 0.75 ? "¾" : ""
  return whole === 0 && mark ? mark : `${fmt(whole)}${mark}`
}

/** A number this big in one box is asked about once before it saves. */
export const BIG_NUMBER = 100

/**
 * Keeps typing to something countable: digits and one decimal point, a comma
 * read as one. Every box takes it. A box counted in quarters used to drop the
 * point, and since a phone sends one key at a time, "1.5" was saved as 15.
 */
export function cleanTyped(raw: string): string {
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
  const parts = it.boxes.flatMap((b, i) => ((values[i] ?? 0) > 0 ? [`${fmt(values[i])} ${unitWord(b.label, values[i])}`] : []))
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
        missing={items.filter((i) => !saved[i.id]).map((i) => i.name)}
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
          <h2 className="ckn__sechead">{t.areas[s.area] ?? s.label}</h2>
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
      // A part-full box shows its whole number here and its quarter on the chips.
      const q = splitQuarters(v)
      return b.quarters && Math.abs(q.whole + q.frac - v) < 0.001 ? (q.whole ? fmt(q.whole) : "") : fmt(v)
    }),
  )
  const [frac, setFrac] = useState<number[]>(() =>
    item.boxes.map((b, i) => {
      const v = initial?.[i] ?? 0
      const q = splitQuarters(v)
      return b.quarters && Math.abs(q.whole + q.frac - v) < 0.001 ? q.frac : 0
    }),
  )
  // Asked once: wiping a number that is already there, and a very big number.
  const [noneArmed, setNoneArmed] = useState(false)
  const [bigOk, setBigOk] = useState(false)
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
    const values = item.boxes.map((_, i) => (parsed[i] ?? 0) + (frac[i] ?? 0))
    const big = values.findIndex((v) => v >= BIG_NUMBER)
    if (big >= 0 && !bigOk) {
      setBigOk(true)
      return setError(t.bigNumber(`${fmt(values[big])} ${item.boxes[big].label}`))
    }
    void send(values)
  }

  /** "None on the shelf" over a number that is already there takes a second tap. */
  const hasNumber = (initial ?? []).some((v) => v > 0) || typed.some((x) => x.trim() !== "") || frac.some((f) => f > 0)
  const none = () => {
    if (hasNumber && !noneArmed) return setNoneArmed(true)
    void send(item.boxes.map(() => 0))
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
          <span className="ckn__mono">{t.areas[item.area] ?? item.areaLabel}</span>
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
              inputMode="decimal"
              enterKeyHint="done"
              aria-label={b.label}
              value={typed[i] ?? ""}
              // Tapping the number picks all of it, so typing replaces it:
              // a cursor landing mid-number turned a fix of 12 into 22.
              onFocus={(e) => e.currentTarget.select()}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur()
              }}
              onChange={(e) => {
                const raw = cleanTyped(e.target.value)
                setError("")
                setBigOk(false)
                setNoneArmed(false)
                setTyped((w) => w.map((x, j) => (j === i ? raw : x)))
                // A new number starts clean: the quarter picked for the old one goes.
                setFrac((fr) => fr.map((x, j) => (j === i ? 0 : x)))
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
                      setNoneArmed(false)
                      // The quarter is the part-full one, on top of whole ones:
                      // a typed "1.5" becomes 1 before the chip adds its part.
                      setTyped((w) => w.map((x, j) => {
                        if (j !== i) return x
                        const n = parseTyped(x)
                        return n != null && !Number.isNaN(n) && n !== Math.floor(n) ? fmt(Math.floor(n)) : x
                      }))
                      setFrac((fr) => fr.map((x, j) => (j === i ? (x === f.v ? 0 : f.v) : x)))
                    }}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
              {(frac[i] ?? 0) > 0 && (
                <b className="ckn__total">
                  {t.total} {sayQuarters((parseTyped(typed[i]) || 0) + frac[i])} {b.label}
                </b>
              )}
            </div>
          )}
        </div>
      ))}
      <div className="ckc__foot ckn__foot">
        {/* In the bar, above Save: under it the message was off the screen. */}
        {(busy || error) && <div className="ckc__err ckn__err" role="alert">{busy ? t.saving : error}</div>}
        <button type="button" className="ckc__btn" disabled={busy} onClick={save}>
          {last ? t.saveLast : t.save}
        </button>
        <div className="ckn__two">
          <button type="button" className={`ckc__btn ckc__btn--ghost${noneArmed ? " ckn__armed" : ""}`} disabled={busy} onClick={none}>
            {noneArmed ? t.noneAgain : t.noneBtn}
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
  missing,
  onBack,
  onDone,
  onSignedOut,
  onClosed,
}: {
  t: Tx
  api: CountApi
  countId: string | null
  left: number
  /** The names of what is not counted yet, in list order. */
  missing: string[]
  onBack: () => void
  onDone: () => void
  onSignedOut: () => void
  onClosed: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  // Sending with items missing closes the store's week: it takes a second tap.
  const [armed, setArmed] = useState(false)
  const finish = async () => {
    if (!countId) return
    if (left > 0 && !armed) return setArmed(true)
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
      {left > 0 && (
        <p className="ckn__missing">
          <b>{t.missing}</b> {missing.slice(0, 8).join(", ")}
          {missing.length > 8 ? `, ${t.andMore(missing.length - 8)}` : ""}
        </p>
      )}
      <p className="ckc__dim ckn__lock">{t.lockNote}</p>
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
        {left > 0 ? (armed ? t.finishAgain(left) : t.finishAnyway) : t.finish}
      </button>
      {left === 0 && (
        <button type="button" className="ckc__btn ckc__btn--ghost" disabled={busy} onClick={onBack}>‹ {t.back}</button>
      )}
    </div>
  )
}
