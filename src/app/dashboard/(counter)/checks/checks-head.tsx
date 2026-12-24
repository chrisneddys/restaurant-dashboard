"use client"

import { useEffect, useRef, type ReactNode } from "react"
import { useRouter } from "next/navigation"
import { PageHead, SubNav, useSurfaceHref } from "@/components/counter"
import { hasUnsavedEdits, LEAVE_MESSAGE } from "@/components/counter/keep/use-leave-guard"
import { shortStoreName } from "@/lib/checks/names"
import { CHECKS_TABS } from "@/lib/counter/nav"

/** The page head every Store checks tab opens with, and its store picker. */
export function ChecksHead({ sub, children }: { sub?: string; children?: ReactNode }) {
  const href = useSurfaceHref()
  return (
    <PageHead title="Store checks" sub={sub}>
      <SubNav items={CHECKS_TABS.map((t) => ({ ...t, href: href(t.href) }))} label="Store checks" />
      {children}
    </PageHead>
  )
}

/** Store chips that move the page to `?store=<id>`. */
export function StorePicker({
  stores,
  current,
  path,
  allLabel,
  extra,
}: {
  stores: Array<{ id: string; name: string }>
  current: string | null
  path: string
  allLabel?: string
  extra?: string
}) {
  const router = useRouter()
  const target = useSurfaceHref()(path)
  const go = (id: string | null) => {
    // Switching store reloads the page's data; ask first over unsaved edits.
    if (hasUnsavedEdits() && !window.confirm(LEAVE_MESSAGE)) return
    const q = new URLSearchParams(extra ?? "")
    if (id) q.set("store", id)
    else q.delete("store")
    const qs = q.toString()
    router.push(qs ? `${target}?${qs}` : target)
  }
  // On a phone the pills scroll sideways: bring the picked store into view.
  const row = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = row.current
    const picked = el?.querySelector<HTMLElement>('[aria-pressed="true"]')
    if (!el || !picked || el.scrollWidth <= el.clientWidth) return
    el.scrollLeft += picked.getBoundingClientRect().left - el.getBoundingClientRect().left - 40
  }, [current])
  return (
    <div ref={row} className="seg" role="group" aria-label="Store">
      {allLabel && (
        <button type="button" aria-pressed={current === null} onClick={() => go(null)}>
          {allLabel}
        </button>
      )}
      {stores.map((s) => (
        <button key={s.id} type="button" aria-pressed={current === s.id} onClick={() => go(s.id)}>
          {shortStoreName(s.name)}
        </button>
      ))}
    </div>
  )
}
