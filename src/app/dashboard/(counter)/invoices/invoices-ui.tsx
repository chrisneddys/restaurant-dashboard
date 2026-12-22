"use client"

import { useCallback, useMemo, type ReactNode } from "react"
import { useSearchParams } from "next/navigation"
import { PageHead, SubNav, useSurfaceHref } from "@/components/counter"
import { INVOICES_TABS } from "@/lib/counter/nav"
import { scopeQuery } from "@/lib/counter/url-state"
import type { InvoiceListRow } from "@/lib/counter/adapters/invoices"

/**
 * Pieces shared by the three Invoices tabs and the invoice page: the head with
 * its tabs, the status glyph (Store checks' shapes, so a status reads the same
 * in greyscale on every screen), and the count tiles Shop opens with.
 */

/**
 * Carries the store and date selection onto an in-section link, the way the
 * rail does (`scopeQuery`). Without it a tile read for Van Nuys opened All
 * invoices on every store, and the two screens printed different counts.
 *
 * It also keeps a phone on the phone: the desk and `/m/invoices` routes draw
 * the same clients, so a desk path is mapped to its phone page there.
 */
export function useScoped(): (href: string) => string {
  const params = useSearchParams()
  const surface = useSurfaceHref()
  const scope = useMemo(() => scopeQuery(new URLSearchParams(params?.toString() ?? "")), [params])
  return useCallback(
    (href: string) => surface(scope ? `${href}${href.includes("?") ? "&" : "?"}${scope}` : href),
    [scope, surface],
  )
}

export function InvoicesHead({ title = "Invoices", sub, children }: { title?: string; sub: string; children?: ReactNode }) {
  const scoped = useScoped()
  const tabs = useMemo(() => INVOICES_TABS.map((t) => ({ ...t, href: scoped(t.href) })), [scoped])
  return (
    <>
      <PageHead title={title} sub={sub}>
        {children}
      </PageHead>
      {/* Beside the head, not in it: on a phone it is the row of words under the title. */}
      <SubNav items={tabs} label="Invoices" />
    </>
  )
}

export type InvoiceGlyphKind = InvoiceListRow["glyph"]

const GLYPH: Record<InvoiceGlyphKind, { cls: string; mark: ReactNode; label: string }> = {
  miss: { cls: "ck-gl--miss", mark: "✕", label: "Does not add up" },
  open: { cls: "ck-gl--open", mark: "◷", label: "Needs a look" },
  ok: { cls: "ck-gl--ok", mark: "✓", label: "Ties out" },
  up: { cls: "ck-gl--up", mark: "·", label: "Credit memo" },
  off: { cls: "ck-gl--closed", mark: "–", label: "Rejected" },
}

export function InvoiceGlyph({ kind, title, small }: { kind: InvoiceGlyphKind; title?: string; small?: boolean }) {
  const g = GLYPH[kind]
  return (
    <span className={`ck-gl ${g.cls}${small ? " ck-gl--sm" : ""}`} role="img" aria-label={title ?? g.label} title={title ?? g.label}>
      {g.mark}
    </span>
  )
}
