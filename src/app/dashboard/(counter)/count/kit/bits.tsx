"use client"

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ButtonHTMLAttributes, type CSSProperties, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { IntentLink as Link } from "@/components/counter/shell/intent-link"
import type { PlainRow, PlainStore } from "@/lib/counter/adapters/inventory-plain"
import { num, qtyWords, usdWords, type PlainFigures, type PlainStatus } from "@/lib/counter/inventory-plain"
import { Photo } from "../photo"
import { Icon, type IconName } from "./icons"

/** The small pieces Inventory's pages are drawn from. Words are always there; colour never says a thing alone. */

const at = (d: number, more?: Record<string, string | number>) => ({ "--d": d, ...more }) as CSSProperties

/** A button. `go`: the one to press. `quiet`: no outline. */
export function Btn({ go, quiet, icon, children, ...rest }: { go?: boolean; quiet?: boolean; icon?: IconName } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" className="inv-b" data-go={go ? "" : undefined} data-quiet={quiet ? "" : undefined} {...rest}>
      {icon ? <Icon name={icon} /> : null}
      {children}
    </button>
  )
}

/** The same button as a link to another page. */
export function BtnLink({ go, quiet, icon, href, children }: { go?: boolean; quiet?: boolean; icon?: IconName; href: string; children: ReactNode }) {
  return (
    <Link className="inv-b" data-go={go ? "" : undefined} data-quiet={quiet ? "" : undefined} href={href}>
      {icon ? <Icon name={icon} /> : null}
      {children}
    </Link>
  )
}

/** Buttons side by side; on a phone they share the width. */
export const Acts = ({ children, middle }: { children: ReactNode; middle?: boolean }) => <div className="inv-acts" data-middle={middle || undefined}>{children}</div>

/** A store's first letter in its own colour. */
export function StoreBadge({ store, size = 38 }: { store: Pick<PlainStore, "name" | "accent">; size?: number }) {
  return <span className="inv-st" style={{ "--c": store.accent, width: size, height: size } as CSSProperties} aria-hidden="true">{store.name.split(" ").map((w) => w[0]).join("").slice(0, 2)}</span>
}

/** Done out of all as a ring round the number; a tick when it is all. `tone` "bad" draws the ring as an alarm. */
export function Ring({ done, of, tone, text, size = 38 }: { done: number; of: number; tone?: "bad" | "late"; text?: ReactNode; size?: number }) {
  const full = of > 0 && done >= of && !tone
  const share = of > 0 ? Math.min(1, done / of) : 0
  return (
    <span className="cks-ring" data-tone={tone ?? (full ? "ok" : "open")} style={{ width: size, height: size }} aria-hidden>
      <svg viewBox="0 0 44 44">
        <circle cx="22" cy="22" r="19" />
        <circle className="v" cx="22" cy="22" r="19" pathLength={100} strokeDasharray={100} strokeDashoffset={100 - share * 100} data-zero={share === 0 || undefined} />
      </svg>
      <b>{text ?? (full ? <Icon name="tick" /> : done)}</b>
    </span>
  )
}

/** One row of the list: what it is, a line under it, a figure at the right and an optional split bar. */
export function Row({ lead, title, sub, end, endSub, extra, current, d = 0, onClick, chevron }: {
  lead?: ReactNode; title: ReactNode; sub?: ReactNode; end?: ReactNode; endSub?: ReactNode; extra?: ReactNode; current?: boolean; d?: number; onClick: () => void; chevron?: boolean
}) {
  return (
    <button type="button" className="inv-r inv-in" style={at(d)} aria-current={current || undefined} onClick={onClick}>
      {lead}
      <span className="inv-x"><b>{title}</b>{sub ? <small>{sub}</small> : null}{extra}</span>
      {end ? <span className="inv-e"><b>{end}</b>{endSub ? <small>{endSub}</small> : null}</span> : null}
      {chevron ? <Icon name="next" /> : null}
    </button>
  )
}

export function ListHead({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return <h3 className="inv-hd">{children}{aside ? <span>{aside}</span> : null}</h3>
}

export type Part = { key: string; label: string; value: number; tone: "bad" | "warn" | "good" | "mut" | "sold" | "left" | "miss" | "moved" }

/** One bar split into its parts, in the order given; the parts slide when the figures change. */
export function Split({ parts, big, say }: { parts: ReadonlyArray<Part>; big?: boolean; say?: string }) {
  const all = parts.reduce((n, p) => n + Math.max(0, p.value), 0)
  let x = 0
  return (
    <span className="inv-sp" data-big={big || undefined} role="img" aria-label={say ?? parts.filter((p) => p.value > 0).map((p) => `${p.label} ${num(p.value)}`).join(", ")}>
      {all > 0 ? parts.map((p, i) => {
        const w = Math.max(0, p.value) / all
        const from = x
        x += w
        return <i key={p.key} data-tone={p.tone} style={at(i, { transform: `translateX(${(from * 100).toFixed(2)}%) scaleX(${w.toFixed(4)})` })} />
      }) : null}
    </span>
  )
}

/** Where an item's week went: sold, moved, left on the shelf, missing. */
export function figureParts(f: PlainFigures): Part[] {
  return [
    { key: "sold", label: "Sold", value: f.sold ?? 0, tone: "sold" },
    { key: "logged", label: "Thrown out", value: f.logged, tone: "warn" },
    { key: "moved", label: "Moved to another store", value: f.movedOut ?? 0, tone: "moved" },
    { key: "left", label: "Left", value: f.left ?? 0, tone: "left" },
    { key: "missing", label: "Missing", value: f.missing ?? 0, tone: "miss" },
  ]
}

const TONE: Record<PlainStatus, "bad" | "warn" | "good" | "mut"> = { missing: "bad", over: "warn", ok: "good", cant: "mut" }

/** What an item's week came to in two short lines: "288 rolls missing" / "about $46". */
export function resultWords(row: Pick<PlainRow, "figs" | "unit">): { big: string; small: string; tone: "bad" | "warn" | "good" | "mut" } {
  const { figs: f, unit } = row
  const q = (n: number) => (unit ? qtyWords(n, unit) : num(n))
  if (f.tag === "cant") return { big: "Can\u2019t tell yet", small: f.reason ?? "", tone: "mut" }
  if (f.tag === "missing") return { big: `${q(f.missing ?? 0)} missing`, small: f.dollars === null ? "no price yet" : `about ${usdWords(f.dollars)}`, tone: "bad" }
  if (f.tag === "over") return { big: `${q(f.left ?? 0)} left`, small: "more than a week sells", tone: "warn" }
  if (f.extra) return { big: `${q(f.extra)} extra`, small: "more than it should", tone: "warn" }
  return { big: "Adds up", small: `${q(f.left ?? 0)} left`, tone: TONE[f.tag] }
}

/** One item in a card: its picture, what it had and sold, the bar, and what it came to. */
export function ItemLine({ row, d = 0, onClick }: { row: PlainRow; d?: number; onClick?: () => void }) {
  const r = resultWords(row)
  const f = row.figs
  const said = f.had !== null && f.sold !== null ? `Had ${num(f.had)}, sold ${num(f.sold)}` : row.unit ? `In ${row.unit.noun}` : ""
  const body = (
    <>
      <Photo rawName={row.rawName} name={row.name} ingredientId={row.id} hasPhoto={row.hasPhoto} lg />
      <span className="inv-x">
        <b>{row.name}</b>
        <small>{f.tag === "cant" ? r.small : said}</small>
        {f.tag === "cant" ? null : <Split parts={figureParts(f)} />}
      </span>
      <span className="inv-e"><b data-tone={r.tone}>{r.big}</b>{f.tag === "cant" ? null : <small>{r.small}</small>}</span>
      {onClick ? <Icon name="next" /> : null}
    </>
  )
  return onClick ? <button type="button" className="inv-i inv-in" style={at(d)} onClick={onClick}>{body}</button> : <div className="inv-i inv-in" style={at(d)}>{body}</div>
}

/** A plain line of facts in a card. */
export function Fact({ lead, title, sub, end, endSub, d = 0 }: { lead?: ReactNode; title: ReactNode; sub?: ReactNode; end?: ReactNode; endSub?: ReactNode; d?: number }) {
  return (
    <div className="inv-i inv-in" data-fact="" style={at(d)}>
      {lead}
      <span className="inv-x"><b>{title}</b>{sub ? <small>{sub}</small> : null}</span>
      {end ? <span className="inv-e"><b>{end}</b>{endSub ? <small>{endSub}</small> : null}</span> : null}
    </div>
  )
}

/** A numbered thing to check, with its buttons. */
export function Check({ n, tone, title, sub, children }: { n: ReactNode; tone?: "ok" | "hot"; title: ReactNode; sub?: ReactNode; children?: ReactNode }) {
  return (
    <div className="inv-c">
      <span className="inv-c__n" data-tone={tone}>{tone === "ok" ? <Icon name="tick" /> : n}</span>
      <span className="inv-x"><b>{title}</b>{sub ? <small>{sub}</small> : null}</span>
      {children ? <span className="inv-c__b">{children}</span> : null}
    </div>
  )
}

/** Less and more, 46px each, with the amount and its unit between. */
export function Stepper({ value, unit, onLess, onMore, min = false, label }: { value: ReactNode; unit: string; onLess: () => void; onMore: () => void; min?: boolean; label: string }) {
  return (
    <span className="inv-step" role="group" aria-label={label}>
      <button type="button" onClick={onLess} disabled={min} aria-label={`One less, ${label}`}><Icon name="minus" /></button>
      <b aria-live="polite">{value}<small>{unit}</small></b>
      <button type="button" onClick={onMore} aria-label={`One more, ${label}`}><Icon name="plus" /></button>
    </span>
  )
}

export type Column = { key: string; label: ReactNode; value: number; text?: string; tone?: "bad"; off?: string; aria: string }

/** A column per week; with `onPick` each is a button and the outline slides to the picked one. */
export function Columns({ items, picked, onPick, height = 148 }: { items: ReadonlyArray<Column>; picked?: string | null; onPick?: (key: string) => void; height?: number }) {
  const top = Math.max(1e-9, ...items.map((x) => x.value))
  const on = items.findIndex((x) => x.key === picked)
  return (
    <div className="inv-cols" style={{ "--n": items.length, "--h": `${height}px`, "--c": Math.max(0, on) } as CSSProperties}>
      {items.map((x, i) => {
        const inner = (
          <>
            <span className="inv-col">
              {x.off ? <q>{x.off}</q> : <i data-tone={x.tone} style={at(i, { transform: `scaleY(${(x.value / top).toFixed(3)})` })} />}
              {x.off ? null : <b style={{ transform: `translateY(${(-(x.value / top) * 100).toFixed(1)}cqh)` }}>{x.text ?? num(x.value)}</b>}
            </span>
            <small>{x.label}</small>
          </>
        )
        return onPick ? (
          <button key={x.key} type="button" aria-pressed={x.key === picked} aria-label={x.aria} onClick={() => onPick(x.key)}>{inner}</button>
        ) : (
          <div key={x.key} role="img" aria-label={x.aria}>{inner}</div>
        )
      })}
      {onPick && on >= 0 ? <span className="inv-cols__at" aria-hidden="true" /> : null}
    </div>
  )
}

export type StripWeek = { key: string; top: string; date: string; tone: "ok" | "bad" | "late" | "now" | null; say: string }

/** The weeks to tap, a dot under each. */
export function WeekStrip({ weeks, week, onWeek }: { weeks: ReadonlyArray<StripWeek>; week: string; onWeek: (key: string) => void }) {
  return (
    <div className="cks-days" role="group" aria-label="Week ending">
      {weeks.map((w) => (
        <button key={w.key} type="button" aria-pressed={w.key === week} onClick={() => onWeek(w.key)}>
          <span>{w.top}</span><b>{w.date}</b><i data-tone={w.tone ?? undefined} />
          <span className="sr-only">{w.say}</span>
        </button>
      ))}
    </div>
  )
}

export const Empty = ({ children }: { children: ReactNode }) => <p className="cks-empty">{children}</p>

/** In the middle of a card: a sign, a few words and what to do. */
export function Middle({ icon, tone, children }: { icon: IconName; tone?: "good" | "warn"; children: ReactNode }) {
  return <div className="inv-mid inv-in"><span className="inv-mid__i" data-tone={tone}><Icon name={icon} /></span>{children}</div>
}

/** The search box over a list. */
export function Search({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  return (
    <label className="inv-find">
      <Icon name="find" />
      <input type="search" autoComplete="off" value={value} placeholder={label} aria-label={label} onChange={(e) => onChange(e.target.value)} />
    </label>
  )
}

type Said = { id: number; text: string; undo?: () => void; bad?: boolean }
const SayContext = createContext<(text: string, opts?: { undo?: () => void; bad?: boolean }) => void>(() => {})

/** `const say = useSay(); say("Saved", { undo })`: a line at the foot of the screen that answers a press. */
export const useSay = () => useContext(SayContext)

/** Holds the page's line of answer. Wrap the page's client once; it also shows over an opened phone card. */
export function SayHost({ children }: { children: ReactNode }) {
  const [said, setSaid] = useState<Said | null>(null)
  const n = useRef(0)
  const say = useCallback((text: string, opts: { undo?: () => void; bad?: boolean } = {}) => setSaid({ id: ++n.current, text, ...opts }), [])
  useEffect(() => {
    if (!said) return
    const id = window.setTimeout(() => setSaid(null), said.undo ? 7000 : 4200)
    return () => window.clearTimeout(id)
  }, [said])
  const value = useMemo(() => say, [say])
  return (
    <SayContext.Provider value={value}>
      {children}
      {/* Inside a phone's opened card when there is one: a modal dialog leaves everything outside it dead to a tap. */}
      {said ? createPortal(
        <div key={said.id} className="inv-say" role={said.bad ? "alert" : "status"} data-bad={said.bad || undefined}>
          <Icon name={said.bad ? "warn" : "tick"} />
          <span>{said.text}</span>
          {said.undo ? <button type="button" onClick={() => { const u = said.undo; setSaid(null); u?.() }}>Undo</button> : null}
        </div>,
        document.querySelector("dialog.inv-view[open]") ?? document.body,
      ) : null}
    </SayContext.Provider>
  )
}
