"use client"

import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { useConfirm } from "@/components/count-flow/confirm"
import { sayNumber } from "@/components/count-flow/numbers"
import type { CountText } from "@/components/count-flow/text"
import { Hold, MOST, Moved, useKeys } from "./keypad"
import { useLeave, type Leave, type LeaveRef } from "./leave"
import { buzz, growFrom, shake } from "./motion"
import { flavorOf, type Done, type Stop } from "./stops"
import { ItemPic } from "./unit-art"
import type { CrewText } from "./words"

/** The tag on the box, so the eye finds the row before it reads it. First match wins. */
const TAGS: Array<[RegExp, string]> = [
  [/diet/i, "#9aa0a6"],
  [/zero/i, "#1b1614"],
  [/co(ke|ca)/i, "#b9281f"],
  [/sprite/i, "#2f8f4e"],
  [/fanta/i, "#ee7d1b"],
  [/pibb/i, "#7a2330"],
  [/hi-?c/i, "#d8443a"],
  [/lemonade/i, "#f2c230"],
]

/** Every soda syrup on one screen, in half boxes. One Save, and each flavor is saved as its own item. */
export function SyrupScreen({ t, x, stop, done, leaveRef, photoFrom, onSave, onLeave }: {
  t: CountText
  x: CrewText
  stop: Stop
  done: Done
  leaveRef: LeaveRef
  photoFrom: DOMRect | null
  onSave: (values: Done, then?: Leave) => void
  onLeave: (to: Leave) => void
}) {
  // The rows as they opened: the list can be read again under a number being typed.
  const [items] = useState(stop.items)
  const [start] = useState(() => items.map((i) => done[i.id]?.[0] ?? 0))
  /** Rows somebody pressed something on. A 0 on any other row is only how it opened. */
  const [touched, setTouched] = useState<readonly number[]>([])
  const [typed, setTyped] = useState(start)
  const [error, setError] = useState("")
  const zero = useConfirm()
  const heading = useRef<HTMLHeadingElement>(null)
  const pic = useRef<HTMLSpanElement>(null)
  const rows = useRef<HTMLDivElement>(null)
  useEffect(() => heading.current?.focus({ preventScroll: true }), [])
  useLayoutEffect(() => growFrom(pic.current, photoFrom), [photoFrom])

  const set = (k: number, change: (n: number) => number) => {
    setError("")
    zero.off()
    buzz(6)
    setTouched((was) => (was.includes(k) ? was : [...was, k]))
    setTyped((w) => w.map((n, i) => (i === k ? Math.min(MOST, Math.max(0, change(n))) : n)))
  }
  const save = (then?: Leave) => {
    const untouched = items.filter((i, k) => !done[i.id] && !touched.includes(k))
    // None left is possible, and a row nobody touched is not it: that takes a second tap, on their names.
    // On the way out nobody is asked: those rows stay not done.
    if (!then && untouched.length && !zero.ok()) {
      setError(untouched.length === items.length ? x.syrupNone : x.syrupLeft(untouched.map((i) => flavorOf(i, t))))
      return shake(rows.current)
    }
    onSave(
      Object.fromEntries(items.flatMap((i, k) => ((done[i.id] ? typed[k] !== start[k] : !then || touched.includes(k)) ? [[i.id, [typed[k]]]] : []))),
      then,
    )
  }
  const { asking, sheet } = useLeave({
    t, leaveRef, onLeave,
    dirty: typed.some((n, i) => n !== start[i]),
    typed: items.flatMap((i, k) => (typed[k] !== start[k] ? [`${flavorOf(i, t)} ${sayNumber(typed[k])}`] : [])).join(", "),
    onSave: save,
  })
  useKeys(!asking, (key) => key === "ok" && save())

  return (
    <>
      <div className="cki-itw">
        <div className="cki-it">
          <div className="cki-hero">
            <ItemPic item={items.find((i) => i.photo) ?? items[0]} big picRef={pic} />
            <div>
              <h1 ref={heading} tabIndex={-1} className="cki-disp">{x.syrups}</h1>
              <p>{x.syrupHelp}</p>
            </div>
          </div>
          <div className="cki-steps sy" ref={rows} onMouseDown={(e) => e.preventDefault()}>
            {items.map((i, k) => {
              const name = flavorOf(i, t)
              return (
                <div key={i.id} className="cki-st" role="group" aria-label={name}>
                  <i style={{ background: TAGS.find(([re]) => re.test(i.name))?.[1] ?? "var(--line-strong)" }} />
                  <b>{name}</b>
                  <button type="button" className="cki-hf" aria-label={`${x.half}, ${name}`} aria-pressed={typed[k] % 1 > 0} onClick={() => set(k, (n) => (n % 1 ? Math.floor(n) : n + 0.5))}>½</button>
                  <Hold label={`${x.less}, ${name}`} icon="minus" onStep={() => set(k, (n) => n - 1)} />
                  <output className="cki-num" data-zero={!typed[k] || undefined} data-long={sayNumber(typed[k]).length > 3 || undefined}><Moved n={typed[k]} say={sayNumber(typed[k])} /></output>
                  <Hold label={`${x.more}, ${name}`} icon="plus" onStep={() => set(k, (n) => n + 1)} />
                </div>
              )
            })}
          </div>
          {error && <p className="cki-err" role="alert">{error}</p>}
        </div>
      </div>
      <div className="cki-fb"><button type="button" className="n" data-arm={zero.state === "off" ? undefined : zero.state} onClick={() => save()}>{t.save}</button></div>
      {sheet}
    </>
  )
}
