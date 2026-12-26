"use client"

import { useState, type CSSProperties, type ReactNode } from "react"
import type { CrewCountItem } from "@/lib/checks/count-view"

/**
 * What has been counted, drawn on a shelf: one little box per case, one bag
 * per bag. The drawing answers "is that what I am looking at?" faster than
 * the number does. A picture of the unit, not of the item, so every item the
 * owner lists has one, photo or not.
 */
type Kind = "box" | "bag" | "pack" | "head" | "sleeve" | "chub" | "bottle" | "jug" | "jar" | "tub" | "tray" | "stick" | "loose"

/** Each drawing's width in a 30-high row, and its shapes. */
const ART: Record<Kind, [width: number, art: ReactNode]> = {
  box: [33, <><path d="M1 7l4-5h23l4 5v22H1z" fill="#c48f52" /><path d="M1 7h31v22H1z" fill="#d6a566" /><path d="M14 2h5v11h-5z" fill="#f0dcb4" /><path d="M5 23h9" stroke="#a87339" strokeWidth="2" /></>],
  bag: [26, <><path d="M5 6c-3 8-4 14-3 22 6 2 16 2 22 0 1-8 0-14-3-22z" fill="#efe6d8" stroke="#bfae96" /><path d="M4 2h18l-2 5H6z" fill="#fdb515" /><path d="M7 14c4 2 8 2 12 0" stroke="#bfae96" fill="none" /></>],
  pack: [28, <><rect x="1" y="11" width="26" height="18" rx="3" fill="#fdb515" /><rect x="1" y="11" width="26" height="6" rx="3" fill="#ffd36a" /><path d="M14 11v18" stroke="#c98a00" strokeWidth="2" /></>],
  head: [27, <><circle cx="13.5" cy="17" r="12" fill="#6aa83c" /><path d="M13.5 6c-5 5-6 14-2 22M13.5 8c5 4 7 11 4 19M4 14c4 0 7 3 8 8" stroke="#d3eaa6" strokeWidth="1.8" fill="none" /></>],
  sleeve: [16, <><rect x="1.5" y="2" width="13" height="27" rx="4" fill="#fff" stroke="#b5aaa0" /><path d="M2 8h12M2 13h12M2 18h12M2 23h12" stroke="#cfc5bb" /></>],
  chub: [14, <><rect x="1.5" y="3" width="11" height="24" rx="5" fill="#c2473f" /><rect x="4" y="1" width="6" height="3" rx="1" fill="#cfc5bb" /><rect x="4" y="26" width="6" height="3" rx="1" fill="#cfc5bb" /><rect x="1.5" y="11" width="11" height="8" fill="#fff3ec" /></>],
  bottle: [15, <><path d="M5 3h5v7c3 2 3.5 4 3.5 7v10a2 2 0 0 1-2 2h-8a2 2 0 0 1-2-2V17c0-3 .5-5 3.5-7z" fill="#3f8f57" /><rect x="4.5" y="1" width="6" height="3" rx="1" fill="#b9b2ab" /><rect x="1.5" y="17" width="12" height="6" fill="#f6ead2" /></>],
  jug: [24, <><path d="M8 4h7v4c5 1 7 3 7 7v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V15c0-4 2-6 6-7z" fill="#eebc2d" /><rect x="7.5" y="1" width="8" height="4" rx="1" fill="#b9281f" /><rect x="5" y="16" width="14" height="8" rx="1" fill="#fff3cf" /></>],
  tub: [29, <><path d="M3 9h23l-2 18a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2z" fill="#a9bd58" /><rect x="1" y="5" width="27" height="5" rx="2" fill="#f7f4ee" stroke="#b5aaa0" /><path d="M8 17h13" stroke="#f0f4d5" strokeWidth="3" /></>],
  jar: [20, <><rect x="2" y="6" width="16" height="23" rx="4" fill="#efc945" /><rect x="3" y="1" width="14" height="5" rx="1.5" fill="#b9281f" /><rect x="2" y="13" width="16" height="8" fill="#fff6d8" /></>],
  tray: [33, <><path d="M1 20h31l-3 9H4z" fill="#b5aaa0" /><circle cx="8" cy="15" r="5" fill="#c2473f" /><circle cx="16.5" cy="15" r="5" fill="#d2574c" /><circle cx="25" cy="15" r="5" fill="#c2473f" /><rect x="1" y="18" width="31" height="4" rx="2" fill="#cfc5bb" /></>],
  stick: [30, <><rect x="1" y="17" width="28" height="12" rx="2" fill="#ffe08a" /><path d="M1 19a2 2 0 0 1 2-2h11v12H3a2 2 0 0 1-2-2z" fill="#fff" /><path d="M14 17v12" stroke="#d9b94e" /></>],
  loose: [30, <><path d="M4 12h22l3 17H1z" fill="#8f877f" /><rect x="3" y="7" width="24" height="5" rx="2" fill="#b9b2ab" /><circle cx="15" cy="20.5" r="5.5" fill="#fff" /><path d="M15 20.5l2.5-3" stroke="#c22a1d" strokeWidth="1.6" strokeLinecap="round" /></>],
}

const KINDS: Array<[RegExp, Kind]> = [
  [/case|box|crate|pallet/, "box"],
  [/bag/, "bag"],
  [/head/, "head"],
  [/sleeve|carton/, "sleeve"],
  [/chub|roll|tube/, "chub"],
  [/bottle|\bcans?\b/, "bottle"],
  [/jug|gallon/, "jug"],
  [/jar/, "jar"],
  [/tub|bucket|\bpans?\b|bin|container/, "tub"],
  [/tray/, "tray"],
  [/stick/, "stick"],
  [/pack|bundle|stack|loa[fv]|dozen/, "pack"],
]

/** Which drawing a box label gets, by the noun it counts: "Trays of patties" is a tray. */
export function unitKind(label: string): Kind {
  const noun = label.toLowerCase().split(" of ")[0]
  return KINDS.find(([re]) => re.test(noun))?.[1] ?? "loose"
}

function Unit({ kind, big = false, className, style }: { kind: Kind; big?: boolean; className?: string; style?: CSSProperties }) {
  const [w, art] = ART[kind]
  return (
    <svg className={className} style={style} width={big ? undefined : w} height={big ? undefined : 30} viewBox={`0 0 ${w} 30`} aria-hidden="true">
      {art}
    </svg>
  )
}

/** One of a box, drawn on its own: the owner's Items & sizes. */
export function UnitPic({ label, className }: { label: string; className?: string }) {
  return <Unit big kind={unitKind(label)} className={className} />
}

/** The item's picture: its photo, or its first box drawn when it has none (or the photo will not load). */
export function ItemPic({ item, big = false, picRef }: { item: CrewCountItem; big?: boolean; picRef?: React.Ref<HTMLSpanElement> }) {
  const [broken, setBroken] = useState(false)
  return (
    <span className="cki-pic" data-big={big || undefined} ref={picRef}>
      {item.photo && !broken ? (
        <img src={item.photo} alt="" decoding={big ? "sync" : "async"} onError={() => setBroken(true)} />
      ) : (
        <Unit big kind={unitKind(item.boxes[0]?.label ?? "")} />
      )}
    </span>
  )
}

const ROOM = 262
const GAP = 14
const MORE = 44

type Group = { kind: Kind; whole: number; part: number; show: number; more: number }

/** How much of each box is drawn: three high, as many across as fit, and "+12" for the rest. Pure. */
export function shelfGroups(labels: string[], values: ReadonlyArray<number>): Group[] {
  const all = labels.map((label, i) => {
    const v = Math.max(0, values[i] ?? 0)
    const whole = Math.floor(v + 1e-9)
    return { kind: unitKind(label), whole, part: v - whole > 0.01 ? v - whole : 0 }
  })
  const width = (g: (typeof all)[number]) => ART[g.kind][0] + 3
  const need = (g: (typeof all)[number]) => Math.ceil((g.whole + (g.part ? 1 : 0)) / 3) * width(g)
  const on = all.filter((g) => need(g) > 0)
  let room = ROOM - GAP * Math.max(0, on.length - 1)
  // The small groups take what they need; the big ones share what is left.
  let left = on.length
  const roomOf = new Map<(typeof all)[number], number>()
  for (const g of [...on].sort((a, b) => need(a) - need(b))) {
    const mine = Math.min(need(g), room / left)
    roomOf.set(g, mine)
    room -= mine
    left -= 1
  }
  return all.map((g) => {
    const mine = roomOf.get(g) ?? 0
    if (need(g) <= mine + 0.5) return { ...g, show: g.whole, more: 0 }
    const show = Math.min(g.whole, Math.max(3, Math.floor((mine - MORE) / width(g)) * 3))
    return { ...g, part: 0, show, more: g.whole - show }
  })
}

/** One drawn unit. Its wait is set as it lands and never again, so a later tap does not restart it. */
function Dropped({ kind, wait, old, style }: { kind: Kind; wait: number; old: boolean; style: CSSProperties }) {
  const [delay] = useState(wait)
  return <Unit kind={kind} className={old ? "old" : "new"} style={{ ...style, animationDelay: `${delay}ms` }} />
}

function Stack({ g, was }: { g: Group; was: number }) {
  const [seen, setSeen] = useState({ show: g.show, from: 0 })
  if (seen.show !== g.show) setSeen({ show: g.show, from: seen.show })
  const at = (j: number): CSSProperties => ({ gridArea: `${3 - (j % 3)} / ${Math.floor(j / 3) + 1}` })
  const w = ART[g.kind][0]
  return (
    <span className="cki-grp">
      {Array.from({ length: g.show }, (_, j) => (
        <Dropped key={j} kind={g.kind} old={j < was} wait={Math.min(Math.max(0, j - seen.from) * 34, 280)} style={at(j)} />
      ))}
      {g.part > 0 && (
        <span className="cki-part" style={{ ...at(g.show), width: w }}>
          <Unit kind={g.kind} />
          <Unit kind={g.kind} style={{ clipPath: `inset(${Math.round((1 - g.part) * 100)}% 0 0 0)` }} />
        </span>
      )}
      {g.more > 0 && <b style={{ gridColumn: g.show / 3 + 1 }}>+{g.more}</b>}
    </span>
  )
}

/** The shelf. `was` are the units entered before, drawn faint while more are added. */
export function Shelf({ item, values, was, hint, says }: { item: CrewCountItem; values: number[]; was: number[] | null; hint: string; says: string }) {
  const groups = shelfGroups(item.boxes.map((b) => b.label), values)
  const empty = !values.some((v) => v > 0)
  return (
    <div className="cki-shelf" role="img" aria-label={empty ? hint : says}>
      <p data-off={!empty || undefined}>{hint}</p>
      {groups.map((g, i) => (
        <Stack key={i} g={g} was={Math.floor(was?.[i] ?? 0)} />
      ))}
    </div>
  )
}
