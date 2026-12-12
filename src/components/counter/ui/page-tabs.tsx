"use client"

import { useRef, useState, type ReactNode } from "react"
import { usePathname, useSearchParams } from "next/navigation"
import { Tabs } from "./tabs"
import { RevealOrder, revealKeyFor } from "@/components/counter/surface/reveal-order"

type PageTab = {
  key: string
  label: string
  content: ReactNode
}

/**
 * A page split into tabs — DESIGN.md "Page layout" rule 2: past the answer
 * and four blocks, a page splits into tabs instead of one long scroll.
 *
 * The open tab lives in the address (`?tab=`), written with the native
 * History API so switching is instant (no server round trip) while reload,
 * back and a shared link still land on the same tab. The default tab (the
 * first, or `initial`) is left out of the address. Desk and phone pass the same keys
 * so a link opens the same tab on either.
 */
export function PageTabs({
  tabs,
  label,
  param = "tab",
  initial,
}: {
  tabs: PageTab[]
  /** Names the group for a screen reader, e.g. "Overview views". */
  label: string
  param?: string
  /** The tab open when the address names none; the first tab if left out. */
  initial?: string
}) {
  const search = useSearchParams()
  const pathname = usePathname()
  // Same view key as the shells: a new store or range starts each panel's
  // chain afresh, a tab switch (excluded from the key) does not.
  const viewKey = revealKeyFor(pathname, search)
  const asked = search.get(param)
  const fallback = tabs.find((t) => t.key === initial)?.key ?? tabs[0]?.key ?? ""
  const active = tabs.find((t) => t.key === asked)?.key ?? fallback

  // Which way the last pick moved along the row, so the panel comes in from
  // that side. Unset until a tab is picked: a page that opens does not slide.
  const [dir, setDir] = useState<"fwd" | "back" | undefined>(undefined)

  const root = useRef<HTMLDivElement>(null)

  const select = (key: string) => {
    // On a phone the tab row stays at the top while the panel scrolls under
    // it. Picked from there, the new panel starts at its top, not wherever
    // the last one had been scrolled to.
    const el = root.current
    const row = el?.querySelector(":scope > .cu-tabs")
    if (el && row && row.getBoundingClientRect().top > el.getBoundingClientRect().top + 1) {
      requestAnimationFrame(() => el.scrollIntoView({ block: "start" }))
    }
    const from = tabs.findIndex((t) => t.key === active)
    const to = tabs.findIndex((t) => t.key === key)
    if (to !== from) setDir(to > from ? "fwd" : "back")
    const next = new URLSearchParams(search.toString())
    if (key === fallback) next.delete(param)
    else next.set(param, key)
    const qs = next.toString()
    window.history.replaceState(null, "", qs ? `${pathname}?${qs}` : pathname)
  }

  // One tab is no choice: draw its content without a row to pick from.
  if (tabs.length === 1) return <div className="cu-pagetabs">{tabs[0].content}</div>
  // Every panel is drawn and the closed ones are `hidden`, the way a closed
  // fold's content was: the sections stream in once, a switch is instant and
  // keeps any half-typed input, and find-in-page still reaches every figure.
  return (
    <div className="cu-pagetabs" ref={root}>
      <Tabs
        label={label}
        active={active}
        items={tabs.map(({ key, label }) => ({ key, label }))}
        onSelect={select}
      />
      {tabs.map((t) => (
        <div
          key={t.key}
          className="cu-pagetabs__panel"
          data-tab={t.key}
          data-dir={t.key === active ? dir : undefined}
          hidden={t.key !== active}
        >
          {/* Each panel reveals top to bottom on its own, so a closed tab
              never holds back the open one (see reveal-order.tsx). */}
          <RevealOrder resetKey={viewKey}>{t.content}</RevealOrder>
        </div>
      ))}
    </div>
  )
}

/**
 * Opens a tab from outside the tab row — an "Edit" button in the summary that
 * opens the editor tab, say — and scrolls the tabs into view.
 */
export function openTab(key: string, param = "tab") {
  const url = new URL(window.location.href)
  url.searchParams.set(param, key)
  window.history.replaceState(null, "", `${url.pathname}${url.search}`)
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches
  document.querySelector(".cu-pagetabs")?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" })
}
