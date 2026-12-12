"use client"

import { type ReactNode } from "react"
import { useSearchParams } from "next/navigation"
import { PageHead, SubNav, useSurfaceHref } from "@/components/counter"
import { INVENTORY_BACK } from "@/lib/counter/nav"

/** Pieces shared by the pages that hang off Inventory (the inventory walk, one item, sizes and list), desk and phone. */

export function CountHead({ sub, children }: { sub: string; children?: ReactNode }) {
  const href = useSurfaceHref()
  // The picked store rides back to Inventory's home with the reader.
  const store = useSearchParams().get("store")
  const q = store ? `?${new URLSearchParams({ store })}` : ""
  return (
    <PageHead title="Inventory" sub={sub}>
      <SubNav items={[{ ...INVENTORY_BACK, href: href(INVENTORY_BACK.href + q) }]} label="Inventory" />
      {children}
    </PageHead>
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
