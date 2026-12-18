"use client"

import { useLayoutEffect, useRef, type RefObject } from "react"
import { useReducedMotion } from "@/components/counter/motion/use-reduced-motion"

/**
 * The editor's two pieces of list motion, transform only and off under
 * reduced motion.
 *
 * `useSettle`: rows that changed place (a keyboard move, a task added or
 * gone above them) travel there instead of jumping. A pointer drag is left
 * alone: its rows already stepped aside while it was held, and the drop
 * commits with their transforms still on, so those tops are not a "before".
 *
 * `useSlideMark`: one highlight behind the picked task that slides from the
 * last pick to the new one, across sections, instead of a new row lighting up.
 */

const SETTLE_MS = 200

export function useSettle(host: RefObject<HTMLElement | null>, dep: string): void {
  const reduced = useReducedMotion()
  const tops = useRef<Map<string, number>>(new Map())
  useLayoutEffect(() => {
    const el = host.current
    if (!el) return
    const measure = () => {
      const now = new Map<string, number>()
      for (const r of el.querySelectorAll<HTMLElement>(":scope > [data-flip-key]")) now.set(r.dataset.flipKey ?? "", r.getBoundingClientRect().top)
      return now
    }
    if (el.hasAttribute("data-reordering")) {
      const raf = requestAnimationFrame(() => (tops.current = measure()))
      return () => cancelAnimationFrame(raf)
    }
    const before = tops.current
    const after = measure()
    tops.current = after
    if (reduced || before.size === 0) return
    const moved: HTMLElement[] = []
    for (const r of el.querySelectorAll<HTMLElement>(":scope > [data-flip-key]")) {
      const was = before.get(r.dataset.flipKey ?? "")
      const now = after.get(r.dataset.flipKey ?? "")
      if (was === undefined || now === undefined || Math.abs(was - now) < 1) continue
      r.style.transition = "none"
      r.style.transform = `translateY(${was - now}px)`
      moved.push(r)
    }
    if (moved.length === 0) return
    void el.getBoundingClientRect()
    const raf = requestAnimationFrame(() => {
      for (const r of moved) {
        r.style.transition = `transform ${SETTLE_MS}ms var(--ct-ease)`
        r.style.transform = ""
      }
    })
    const done = setTimeout(() => {
      for (const r of moved) r.style.transition = ""
    }, SETTLE_MS + 40)
    return () => {
      cancelAnimationFrame(raf)
      clearTimeout(done)
    }
  }, [host, dep, reduced])
}

export function useSlideMark(list: RefObject<HTMLElement | null>, mark: RefObject<HTMLElement | null>, dep: unknown): void {
  useLayoutEffect(() => {
    const el = list.current
    const m = mark.current
    if (!el || !m) return
    const place = () => {
      const row = el.querySelector<HTMLElement>("[data-selected]")
      if (!row) {
        m.removeAttribute("data-on")
        return
      }
      const box = el.getBoundingClientRect()
      const r = row.getBoundingClientRect()
      // Appearing (nothing was picked): put it there, then let it slide from then on.
      const snap = !m.hasAttribute("data-on")
      if (snap) m.setAttribute("data-snap", "")
      m.style.setProperty("left", `${r.left - box.left}px`)
      m.style.setProperty("width", `${r.width}px`)
      m.style.setProperty("height", `${r.height}px`)
      m.style.setProperty("transform", `translateY(${r.top - box.top}px)`)
      m.setAttribute("data-on", "")
      if (snap) requestAnimationFrame(() => m.removeAttribute("data-snap"))
    }
    place()
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place)
    ro?.observe(el)
    return () => ro?.disconnect()
  }, [list, mark, dep])
}
