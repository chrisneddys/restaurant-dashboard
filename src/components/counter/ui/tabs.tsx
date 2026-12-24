"use client"

import { useLayoutEffect, useRef, type ReactNode } from "react"
import { IntentLink as Link } from "@/components/counter/shell/intent-link"

/** `badge` sits after the label, e.g. how many are new. */
type TabItem = { key: string; label: string; href?: string; badge?: ReactNode }

/**
 * A segmented switch: links when each tab is a route, buttons when it is
 * local state. Fills the width on a phone-width container, and wraps onto a
 * second line when the tabs don't fit: it never scrolls sideways.
 *
 * The highlight is one pill that slides to the picked tab (transform only;
 * its size is set, not animated). It is measured after the first paint, so
 * the server render and a browser without script show the highlight on the
 * tab itself, exactly as before.
 *
 * Shared block: replaces `.seg`, `.pp-tabs`, `.rs-seg`, `.iv-sw`,
 * `.cd-switch` and `.ck-secswitch`. (`MTabs`, the phone's bottom bar, is
 * navigation chrome and stays the shell's.)
 */
export function Tabs({
  items,
  active,
  onSelect,
  label,
}: {
  items: TabItem[]
  active: string
  onSelect?: (key: string) => void
  /** Names the group for a screen reader, e.g. "Period". */
  label: string
}) {
  const track = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = track.current
    if (!el) return
    const place = () => {
      const first = el.querySelector<HTMLElement>(".cu-tab")
      const last = el.querySelector<HTMLElement>(".cu-tab:last-child")
      // Tabs that don't fit wrap onto another line; the page then stops pinning them.
      el.dataset.lines = first && last && last.offsetTop > first.offsetTop ? "many" : "one"
      const on = el.querySelector<HTMLElement>('.cu-tab[aria-pressed="true"],.cu-tab[aria-current="page"]')
      if (!on) {
        delete el.dataset.pill
        return
      }
      el.style.setProperty("--cu-pill-x", `${on.offsetLeft}px`)
      el.style.setProperty("--cu-pill-y", `${on.offsetTop}px`)
      el.style.setProperty("--cu-pill-w", `${on.offsetWidth}px`)
      el.style.setProperty("--cu-pill-h", `${on.offsetHeight}px`)
      el.dataset.pill = "on"
    }
    place()
    // The tabs change width, and line, with their container.
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place)
    ro?.observe(el)
    return () => ro?.disconnect()
  }, [active, items])
  return (
    <div className="cu-tabs">
      <div className="cu-tabs__in" role="group" aria-label={label} ref={track}>
        <span className="cu-tabs__pill" aria-hidden />
        {items.map((t) =>
          t.href ? (
            <Link
              key={t.key}
              href={t.href}
              className="cu-tab"
              aria-current={t.key === active ? "page" : undefined}
            >
              {t.label}
              {t.badge}
            </Link>
          ) : (
            <button
              key={t.key}
              type="button"
              className="cu-tab"
              aria-pressed={t.key === active}
              onClick={() => onSelect?.(t.key)}
            >
              {t.label}
              {t.badge}
            </button>
          ),
        )}
      </div>
    </div>
  )
}
