"use client"

import { useEffect, useLayoutEffect, useRef, type KeyboardEvent, type PointerEvent, type RefObject } from "react"
import { flushSync } from "react-dom"
import { useReducedMotion } from "@/components/counter/motion/use-reduced-motion"

/**
 * The editor's list motion, transform only and off under reduced motion.
 *
 * `useGlide`: whatever shifts place (a task opened above it, a row added,
 * moved or gone) travels there instead of jumping.
 *
 * `useDragList`: drag a row by its grip. The row follows the finger or mouse,
 * the others step aside, the list scrolls by itself near its top and bottom
 * edge, and the row settles into its new place. The arrow keys on the grip do
 * the same one place at a time. (The shared `useDragReorder` puts the row back
 * when anything scrolls, so a list taller than its box could not be dragged
 * end to end.)
 */

const GLIDE_MS = 260
const EASE = "cubic-bezier(.22,1,.36,1)"
/** How near an edge, in px, a held row starts the list scrolling, and how far each frame. */
const EDGE = 56
const EDGE_STEP = 8

function glide(el: HTMLElement, from: number, ms = GLIDE_MS) {
  if (typeof el.animate !== "function") return
  el.animate([{ transform: `translateY(${from}px)` }, { transform: "none" }], { duration: ms, easing: EASE })
}

/** Marks each moving thing `mark="<its key>"` inside `host`; `offsetTop` ignores transforms, so a glide under way is never measured. */
export function useGlide(host: RefObject<HTMLElement | null>, mark: "data-f" | "data-g"): void {
  const reduced = useReducedMotion()
  const tops = useRef<Map<string, number>>(new Map())
  useLayoutEffect(() => {
    const el = host.current
    if (!el || el.offsetParent === null) return
    const before = tops.current
    const now = new Map<string, number>()
    const still = reduced || el.querySelector("[data-reordering]") !== null
    for (const r of el.querySelectorAll<HTMLElement>(`[${mark}]`)) {
      const k = r.getAttribute(mark) ?? ""
      const y = r.offsetTop
      now.set(k, y)
      const was = before.get(k)
      if (!still && was !== undefined && Math.abs(was - y) > 1) glide(r, was - y)
    }
    tops.current = now
  })
  // A change this list was not drawn again for (a photo loading in the open
  // task) is only noted, so the next one glides from where things are.
  useEffect(() => {
    const el = host.current
    if (!el || typeof ResizeObserver === "undefined") return
    const ro = new ResizeObserver(() => {
      if (el.offsetParent === null) return
      const now = new Map<string, number>()
      for (const r of el.querySelectorAll<HTMLElement>(`[${mark}]`)) now.set(r.getAttribute(mark) ?? "", r.offsetTop)
      tops.current = now
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [host, mark])
}

/** The nearest box around `el` that scrolls up and down, or the page. */
export function scrollerOf(el: Element): HTMLElement {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const y = getComputedStyle(p).overflowY
    if (y === "auto" || y === "scroll") return p
  }
  return (document.scrollingElement ?? document.documentElement) as HTMLElement
}

/** Where a row held `dy` px from its place lands, given every row's top and height (heights may differ). */
export function landing(rows: ReadonlyArray<{ top: number; height: number }>, from: number, dy: number): number {
  const a = rows[from].top + dy
  const b = a + rows[from].height
  let to = from
  rows.forEach((r, i) => {
    if (i < from && a < r.top + r.height / 2) to = Math.min(to, i)
    if (i > from && b > r.top + r.height / 2) to = Math.max(to, i)
  })
  return to
}

type OnMove = (from: number, to: number) => void

export function useDragList() {
  const reduced = useReducedMotion()
  // The held row's clean-up, so a second drag, a key press or an unmount ends it properly.
  const end = useRef<(() => void) | null>(null)
  useEffect(() => () => end.current?.(), [])

  const rowsOf = (el: Element) => {
    const row = el.closest<HTMLElement>("[data-reorder-row]")
    const all = row?.parentElement ? [...row.parentElement.children].filter((c): c is HTMLElement => c instanceof HTMLElement && c.hasAttribute("data-reorder-row")) : []
    return { row, all }
  }

  const grip = (index: number, onMove: OnMove, onGrab?: () => void) => ({
    "data-reorder-grip": "",
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      if (e.button !== 0) return
      const { row, all } = rowsOf(e.currentTarget)
      if (!row || all.length < 2) return
      e.preventDefault()
      e.currentTarget.focus({ preventScroll: true })
      end.current?.()
      const box = scrollerOf(row)
      const parent = row.parentElement!
      parent.dataset.reordering = ""
      if (onGrab) {
        // An open task closes as it is picked up; its row stays under the finger.
        const y = row.getBoundingClientRect().top
        flushSync(onGrab)
        box.scrollTop += row.getBoundingClientRect().top - y
      }
      const rows = all.map((r) => ({ top: r.offsetTop, height: r.offsetHeight }))
      const h = rows[index].height
      const last = rows[rows.length - 1]
      const min = rows[0].top - rows[index].top
      const max = last.top + last.height - h - rows[index].top
      const startY = e.clientY
      const startScroll = box.scrollTop
      const pointer = e.pointerId
      let y = startY
      let dy = 0
      let to = index
      let raf = 0
      row.dataset.dragging = ""
      const ac = new AbortController()
      const put = () => {
        dy = Math.max(min - 10, Math.min(max + 10, y - startY + box.scrollTop - startScroll))
        to = landing(rows, index, dy)
        row.style.transform = `translateY(${dy}px) scale(1.012)`
        all.forEach((r, i) => {
          if (i === index) return
          const shift = i > index && i <= to ? -h : i < index && i >= to ? h : 0
          r.style.transform = shift ? `translateY(${shift}px)` : ""
        })
      }
      const clear = () => {
        cancelAnimationFrame(raf)
        ac.abort()
        for (const r of all) r.style.transform = ""
        delete row.dataset.dragging
        delete parent.dataset.reordering
        if (end.current === clear) end.current = null
      }
      end.current = clear
      const tick = () => {
        // Only once the hand has moved: picking up a row by the edge must not scroll on its own.
        if (y !== startY) {
          const page = box === document.scrollingElement
          const r = page ? { top: 0, bottom: window.innerHeight } : box.getBoundingClientRect()
          const by = y < r.top + EDGE ? -EDGE_STEP : y > r.bottom - EDGE ? EDGE_STEP : 0
          if (by) {
            const was = box.scrollTop
            box.scrollTop = was + by
            if (box.scrollTop !== was) put()
          }
        }
        raf = requestAnimationFrame(tick)
      }
      raf = requestAnimationFrame(tick)
      // Only the finger or mouse that picked the row up moves or drops it.
      const mine = (ev: globalThis.PointerEvent) => ev.pointerId === pointer
      const drop = (ev: globalThis.PointerEvent, keep: boolean) => {
        if (!mine(ev)) return
        const goes = keep ? to : index
        const land = goes > index ? rows[goes].top + rows[goes].height - h - rows[index].top : rows[goes].top - rows[index].top
        const left = dy - land
        // The new order goes in before the transforms come off, so no frame shows the old one.
        if (goes !== index) flushSync(() => onMove(index, goes))
        clear()
        if (!reduced && Math.abs(left) > 1) glide(row, left)
      }
      window.addEventListener(
        "pointermove",
        (ev) => {
          if (!mine(ev)) return
          y = ev.clientY
          put()
        },
        { signal: ac.signal },
      )
      window.addEventListener("pointerup", (ev) => drop(ev, true), { signal: ac.signal })
      window.addEventListener("pointercancel", (ev) => drop(ev, false), { signal: ac.signal })
    },
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
      if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return
      const { row, all } = rowsOf(e.currentTarget)
      const to = index + (e.key === "ArrowUp" ? -1 : 1)
      if (!row || to < 0 || to >= all.length) return
      e.preventDefault()
      // A row still held by a pointer was measured against the old order.
      end.current?.()
      const parent = row.parentElement
      flushSync(() => onMove(index, to))
      // Put the focus back on the row's grip, so the next press keeps moving it.
      const moved = parent ? [...parent.children].filter((c) => c.hasAttribute("data-reorder-row"))[to] : null
      moved?.querySelector<HTMLElement>("[data-reorder-grip]")?.focus()
    },
  })

  return { grip }
}
