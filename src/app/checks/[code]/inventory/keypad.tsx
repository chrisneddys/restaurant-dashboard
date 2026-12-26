"use client"

import { useEffect, useRef, useState } from "react"
import { fmt } from "@/components/count-flow/numbers"
import type { CountText } from "@/components/count-flow/text"
import { Ico } from "./parts"
import type { CrewText } from "./words"

/** The most a box takes from the pad or +. */
export const MOST = 9999
const PARTS = [0, 0.5, 0.25, 0.75]

/** The number being typed, and how the next key lands on it: `fresh` replaces it, `point` is what was typed after a ".". */
export type Entry = { n: number; fresh: boolean; point: string | null }

/** One key on a number. "half" goes round ½, ¼, ¾ and off. Pure. */
export function pressKey({ n, fresh, point }: Entry, key: string): Entry {
  const whole = Math.floor(n)
  if (key === "half") {
    const at = PARTS.indexOf(Math.round((n - whole) * 100) / 100)
    return { n: whole + PARTS[(at + 1) % PARTS.length], fresh: false, point: null }
  }
  if (key === "del") {
    if (point === "") return { n: whole, fresh: false, point: null }
    if (point) {
      const rest = point.slice(0, -1)
      return { n: Number(`${whole}.${rest}0`), fresh: false, point: rest }
    }
    return { n: n > whole ? whole : Math.floor(n / 10), fresh: false, point: null }
  }
  if (key === ".") return { n: fresh ? 0 : whole, fresh: false, point: "" }
  if (point !== null) {
    const more = (point + key).slice(0, 2)
    return { n: Number(`${whole}.${more}`), fresh: false, point: more }
  }
  const next = (fresh ? 0 : whole) * 10 + Number(key)
  return next > MOST ? { n, fresh, point } : { n: next, fresh: false, point: null }
}

/**
 * The number pad, always there under the item, so nothing slides over the
 * boxes and the last key is always in the same place: the next box, then Save.
 */
export function Keypad({ t, x, ok, ask, half, halves, none, onKey, onOk, onNone, onSkip }: {
  t: CountText
  x: CrewText
  /** What the tall key says: "Next: bags", "Save". */
  ok: string
  /** The tall key is asking to be pressed again. */
  ask?: string
  /** The box being typed in may be said in ¼, ½ and ¾ (Items & sizes, "Let them say"). */
  half: boolean
  /** Some box of this item may: "." then sits beside 0 for every box, so no key moves from box to box. */
  halves: boolean
  /** None left: whether it is asking to be tapped again. Left out where it is not offered, with Skip. */
  none?: "off" | "wait" | "ready"
  onKey: (key: string) => void
  onOk: () => void
  onNone: () => void
  onSkip: () => void
}) {
  const digit = (k: string) => <button key={k} type="button" onClick={() => onKey(k)}>{k}</button>
  const point = <button type="button" className="t p" aria-label={x.point} onClick={() => onKey(".")}>.</button>
  const noneKey = none && <button type="button" className="t s" data-arm={none === "off" ? undefined : none} onClick={onNone}>{none === "off" ? t.noneBtn : t.noneAgain}</button>
  const skipKey = none && <button type="button" className="t s" onClick={onSkip}>{t.skip}</button>
  return (
    // The mouse never takes the focus here, so Enter stays "next" after a click on a key.
    <div className="cki-dock" onMouseDown={(e) => e.preventDefault()}>
      <div className="cki-kp">
        {["1", "2", "3"].map(digit)}
        <button type="button" className="t" aria-label={t.del} onClick={() => onKey("del")}><Ico name="del" /></button>
        {["4", "5", "6"].map(digit)}
        {half ? <button type="button" className="t" aria-label={x.part} onClick={() => onKey("half")}>½ ¼ ¾</button> : halves ? <span /> : point}
        {["7", "8", "9"].map(digit)}
        <button type="button" className="ok" data-arm={ask} onClick={onOk}><span key={ok}>{ok}</span></button>
        {halves && none ? (
          // Four in the room of three. Asking "Tap again" takes the "." 's room, and 0 and Skip stay where they are.
          <div className="four">{noneKey}{none === "off" && point}{digit("0")}{skipKey}</div>
        ) : (
          <>
            {noneKey ?? (halves ? point : <span />)}
            {digit("0")}
            {skipKey ?? <span />}
          </>
        )}
      </div>
    </div>
  )
}

/** Typing on a computer: digits, ".", Backspace, Enter for the tall key, up and down between boxes. */
export function useKeys(on: boolean, press: (key: string) => void) {
  const latest = useRef(press)
  useEffect(() => {
    latest.current = press
  })
  useEffect(() => {
    if (!on) return
    const down = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return
      const at = e.target instanceof Element ? e.target : null
      if (at?.closest("input, textarea, select, [contenteditable=true]")) return
      const key = /^\d$/.test(e.key) ? e.key : { ".": ".", ",": ".", Backspace: "del", Enter: "ok", ArrowUp: "up", ArrowDown: "down" }[e.key]
      if (!key || (key === "ok" && (e.repeat || at?.closest("a, button")))) return
      e.preventDefault()
      latest.current(key)
    }
    window.addEventListener("keydown", down)
    return () => window.removeEventListener("keydown", down)
  }, [on])
}

/** − or +: a tap is one, holding it runs. */
export function Hold({ icon, label, onStep }: { icon: "plus" | "minus"; label: string; onStep: () => void }) {
  const timer = useRef<number | null>(null)
  const ran = useRef(false)
  const latest = useRef(onStep)
  useEffect(() => {
    latest.current = onStep
  })
  const stop = () => {
    if (timer.current !== null) window.clearTimeout(timer.current)
    timer.current = null
  }
  useEffect(() => stop, [])
  return (
    <button
      type="button"
      className="cki-rb"
      aria-label={label}
      onPointerDown={() => {
        ran.current = false
        stop()
        const run = () => {
          ran.current = true
          latest.current()
          timer.current = window.setTimeout(run, 95)
        }
        timer.current = window.setTimeout(run, 420)
      }}
      onPointerUp={stop}
      onPointerLeave={stop}
      onPointerCancel={stop}
      onContextMenu={(e) => e.preventDefault()}
      onClick={() => {
        stop()
        // The tap that ends a hold is not one more.
        if (!ran.current) onStep()
        ran.current = false
      }}
    >
      <Ico name={icon} />
    </button>
  )
}

/** A number that moves the way it went: up from below, down from above. Not on its first showing. */
export function Moved({ n, say }: { n: number; say: string }) {
  const [was, setWas] = useState({ n, dir: "" })
  if (was.n !== n) setWas({ n, dir: n > was.n ? "up" : "down" })
  return <span key={fmt(n)} data-went={was.dir || undefined}>{say}</span>
}
