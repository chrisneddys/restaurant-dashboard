"use client"

import { useCallback, useMemo, type ReactNode } from "react"
import { useSearchParams } from "next/navigation"
import { PageHead, SubNav, useSurfaceHref, type FigureProps } from "@/components/counter"
import { INVOICES_TABS } from "@/lib/counter/nav"
import { scopeQuery } from "@/lib/counter/url-state"
import type { InvoiceListRow } from "@/lib/counter/adapters/invoices"
import { Tile as UiTile, Tiles as UiTiles } from "@/components/counter/ui"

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

export function InvoicesHead({ sub, children }: { sub: string; children?: ReactNode }) {
  const scoped = useScoped()
  const tabs = useMemo(() => INVOICES_TABS.map((t) => ({ ...t, href: scoped(t.href) })), [scoped])
  return (
    <PageHead title="Invoices" sub={sub}>
      <SubNav items={tabs} label="Invoices" />
      {children}
    </PageHead>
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

export function InvoiceLegend() {
  return (
    <div className="ck-legend">
      {(["miss", "open", "ok", "up", "off"] as const).map((g) => (
        <span key={g}>
          <InvoiceGlyph kind={g} small />
          {GLYPH[g].label}
        </span>
      ))}
    </div>
  )
}

/**
 * An adapter's strip, drawn as Shop's count tiles. The figures are the
 * adapter's own `FigureProps` — this only changes how they look. A cell whose
 * delta the adapter marks as bad news is the one tile drawn in red.
 */
export function Tiles({ cells, hrefs }: { cells: FigureProps[]; hrefs?: Array<string | null> }) {
  const scoped = useScoped()
  return (
    <UiTiles>
      {cells.map((c, i) => {
        const href = hrefs?.[i]
        return (
          <UiTile
            key={c.label}
            label={c.label}
            value={c.value}
            sub={c.delta || undefined}
            bad={c.deltaTone === "is-down"}
            href={href ? scoped(href) : undefined}
          />
        )
      })}
    </UiTiles>
  )
}
