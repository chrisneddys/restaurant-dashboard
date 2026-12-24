"use client"

import type { ReactNode } from "react"
import type { CrewCountItem } from "@/lib/checks/count-view"
import type { CountText, Lang } from "@/components/count-flow/text"
import { nameOf } from "@/components/count-flow/numbers"
import { ItemPic } from "./unit-art"
import { sayValues, type CrewText } from "./words"
import type { Kept } from "./count-sync"

const ICONS = {
  tick: ["M5 12.5l4.5 4.5L19 7.5", 3],
  back: ["M15 5l-7 7 7 7", 2.4],
  go: ["M9 5l7 7-7 7", 2.4],
  find: ["M11 4.5a6.5 6.5 0 1 0 0 13a6.5 6.5 0 1 0 0-13M16 16l4.5 4.5", 2.2],
  plus: ["M12 5v14M5 12h14", 2.6],
  minus: ["M5 12h14", 2.6],
  off: ["M3 3l18 18M5 12.5a10 10 0 0 1 4-2.3M19 12.5a10 10 0 0 0-5-2.5M8.5 16a5 5 0 0 1 6-.5M12 20h.01", 2],
  redo: ["M4 12a8 8 0 1 0 2.5-5.8L4 8.5M4 4v4.5h4.5", 2.2],
  undo: ["M9 14L4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3", 2.2],
  phone: ["M9.5 3h5A2.5 2.5 0 0 1 17 5.5v13a2.5 2.5 0 0 1-2.5 2.5h-5A2.5 2.5 0 0 1 7 18.5v-13A2.5 2.5 0 0 1 9.5 3M11 18h2", 2],
  alert: ["M12 7v6M12 17h.01M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18", 2.2],
  down: ["M12 4v11M7 11l5 5 5-5M5 20h14", 2.2],
  del: ["M9 5h11v14H9l-6-7zM12.5 9.5l5 5M17.5 9.5l-5 5", 2],
} as const satisfies Record<string, readonly [string, number]>

export function Ico({ name }: { name: keyof typeof ICONS }) {
  const [d, w] = ICONS[name]
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={w} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  )
}

export function LangSwitch({ lang, label, onPick }: { lang: Lang; label: string; onPick: (l: Lang) => void }) {
  return (
    <span className="cki-lang" data-on={lang} role="group" aria-label={label}>
      {(["en", "es"] as const).map((l) => (
        <button key={l} type="button" aria-pressed={lang === l} onClick={() => onPick(l)}>{l.toUpperCase()}</button>
      ))}
    </span>
  )
}

export function Back({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <button type="button" className="cki-back" onClick={onClick}><Ico name="back" />{children}</button>
  )
}

/** The ring round how many are done; `n` of `of`, or whatever is put in it. */
export function Ring({ n, of, size, children }: { n: number; of: number; size: number; children: ReactNode }) {
  const r = (size - 6) / 2
  return (
    <span className="cki-ring" style={{ width: size, height: size }}>
      <svg viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={r} />
        <circle className="v" cx={size / 2} cy={size / 2} r={r} pathLength={100} strokeDasharray="100 100" strokeDashoffset={of ? 100 - (100 * n) / of : 100} opacity={n ? 1 : 0} />
      </svg>
      <b>{children}</b>
    </span>
  )
}

export function Banner({ tone, icon, children, action }: { tone: "warn" | "good" | "bad"; icon: keyof typeof ICONS; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="cki-ban" data-tone={tone}>
      <Ico name={icon} />
      <span role="status">{children}</span>
      {action}
    </div>
  )
}

export type RowState = {
  values: number[] | undefined
  /** On this phone, not on the server yet. */
  waiting?: boolean
  kept?: Kept
  /** Changed after it was sent: the numbers as sent (null: not entered then). */
  was?: number[] | null
}

/** One item on a list: its picture, its name, what is entered for it. */
export function ItemRow({ t, x, item, row, n = 0, mark = false, onOpen }: {
  t: CountText
  x: CrewText
  item: CrewCountItem
  row: RowState
  n?: number
  /** The item just worked on: it is pointed out once. */
  mark?: boolean
  onOpen: (pic: DOMRect | null) => void
}) {
  const name = nameOf(item, t)
  const { values, waiting, kept, was } = row
  return (
    <li className="cki-row cki-rise" data-done={values ? "" : undefined} data-mark={mark || undefined} style={{ animationDelay: `calc(var(--ct-dur-step) * ${Math.min(n, 7)})` }}>
      <button type="button" onClick={(e) => onOpen(e.currentTarget.querySelector(".cki-pic")?.getBoundingClientRect() ?? null)}>
        <ItemPic item={item} />
        <span className="cki-rowt">
          <b>{name.main}</b>
          {name.sub && <i lang="en">{name.sub}</i>}
          <span className={waiting ? "warn" : values ? "good" : ""}>{values ? sayValues(item, values, t) : t.notYet}</span>
          {waiting && <span className="warn">{x.onPhone}</span>}
          {kept && <span className="bad">{x.notSent(sayValues(item, kept.values, t))}</span>}
          {was !== undefined && <span>{x.changedWas}{was ? sayValues(item, was, t) : t.notEntered}</span>}
        </span>
        <span className="cki-box"><Ico name={values ? "tick" : "go"} /></span>
      </button>
    </li>
  )
}
