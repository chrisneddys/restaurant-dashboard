"use client"

import { type ReactNode } from "react"
import { IntentLink as Link } from "@/components/counter/shell/intent-link"
import { useSearchParams } from "next/navigation"
import { PAGE_TITLE_ID, useSurfaceHref } from "@/components/counter"
import { INVENTORY_BACK } from "@/lib/counter/nav"

/** Pieces shared by the pages that hang off Inventory (the inventory walk, one item, items and sizes), desk and phone. */

/**
 * The head of a page that hangs off Inventory: the same "‹ Title" head the
 * Inventory screens draw (`Screen` in inventory-ui), a back arrow to
 * Inventory's home and the page's own name, with a one-line caption under
 * it if it needs one. No store bar: these pages are not scoped by the store chips.
 */
export function CountHead({ title, sub, children }: { title: string; sub?: string; children?: ReactNode }) {
  const href = useSurfaceHref()
  // The picked store rides back to Inventory's home with the reader.
  const store = useSearchParams().get("store")
  const q = store ? `?${new URLSearchParams({ store })}` : ""
  return (
    <div className="ih ih--head">
      <header className="ih-top ih-top--sub">
        <Link className="ih-back" href={href(INVENTORY_BACK.href + q)} aria-label="Back to Inventory">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M15 6l-6 6 6 6" />
          </svg>
        </Link>
        <h2 id={PAGE_TITLE_ID} className="ih-title">{title}</h2>
        {children}
      </header>
      {sub && <p className="ih-lede">{sub}</p>}
    </div>
  )
}

export function money(n: number): string {
  const neg = n < 0
  const s = Math.abs(n).toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return neg ? `−${s}` : s
}

export type Outcome = { ok: boolean; text: string } | null

export function OutcomeLine({ outcome }: { outcome: Outcome }) {
  return (
    <span className={`cw__msg ${outcome ? (outcome.ok ? "cw__msg--ok" : "cw__msg--bad") : ""}`} role="status">
      {outcome?.text ?? ""}
    </span>
  )
}
