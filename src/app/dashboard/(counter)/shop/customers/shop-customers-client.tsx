"use client"

import { useState } from "react"
import { IntentLink as Link } from "@/components/counter/shell/intent-link"
import { useRouter } from "next/navigation"
import { Section, useCounterTransition, usePageChrome, useSurfaceHref } from "@/components/counter"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { CustomerView, CustomersData, CustomersSections } from "@/lib/counter/adapters/shop"
import { ShopGlyphMark, ShopHead } from "../shop-ui"

/** Shop — Customers. One row per email; one customer opens beside the list with their orders. */
export function ShopCustomersClient({ sections }: { sections: SectionSources<CustomersSections> }) {
  usePageChrome({ leaf: "Customers" })
  const { pending } = useCounterTransition()
  return (
    <>
      <ShopHead sub="Everyone who has ordered from chrisneddys.com" />
      <Section bare title="Customers" data={sections.customers} pending={pending}>
        {(d) => <Customers data={d} />}
      </Section>
    </>
  )
}

function useGo() {
  const surface = useSurfaceHref()
  const router = useRouter()
  const { startTransition } = useCounterTransition()
  return (q: Record<string, string | null>) => {
    const sp = new URLSearchParams(window.location.search)
    for (const [k, v] of Object.entries(q)) {
      if (v === null || v === "") sp.delete(k)
      else sp.set(k, v)
    }
    const qs = sp.toString()
    startTransition(() => router.push(surface(qs ? `/dashboard/shop/customers?${qs}` : "/dashboard/shop/customers"), { scroll: false }))
  }
}

function Customers({ data }: { data: CustomersData }) {
  const go = useGo()
  const [q, setQ] = useState(data.query)
  const [all, setAll] = useState(false)
  const shown = all ? data.rows : data.rows.slice(0, 8)
  return (
    <div className="sh-page">
      <form
        className="ck-row sh-find"
        role="search"
        onSubmit={(e) => {
          e.preventDefault()
          go({ q, customer: null })
        }}
      >
        <input className="ck-input" placeholder="Name or email" aria-label="Find a customer" value={q} onChange={(e) => setQ(e.target.value)} />
        <button type="submit" className="btn">
          Find
        </button>
        <span className="ck-mono">{data.rows.length} customers</span>
      </form>
      <div className={data.selected ? "ck-split sh-split" : "sh-one"}>
        <div className="sh-queue">
          {data.rows.length === 0 && <p className="sh-empty">{data.query ? "Nobody matches that." : "No customers yet."}</p>}
          {shown.map((c) => (
            <button
              key={c.key}
              type="button"
              className={`sh-cust${data.selected?.key === c.key ? " sh-order--sel" : ""}`}
              onClick={() => go({ customer: c.key })}
              aria-pressed={data.selected?.key === c.key}
            >
              <span className="sh-av" aria-hidden>
                {initials(c.name)}
              </span>
              <span className="who">
                <b>{c.name}</b>
                <span className="ck-mono">{c.email}</span>
              </span>
              <span className="what">
                {c.orders} {c.orders === 1 ? "order" : "orders"}
                {c.refunded > 0 ? ` · ${c.refunded} refunded` : ""}
                {c.last ? ` · last ${c.last}` : ""}
              </span>
              <span className="amt">{c.spent}</span>
            </button>
          ))}
          {data.rows.length > shown.length && (
            <button type="button" className="btn sh-all" onClick={() => setAll(true)}>
              Show all {data.rows.length}
            </button>
          )}
        </div>
        {data.selected && <Drawer c={data.selected} onClose={() => go({ customer: null })} />}
      </div>
    </div>
  )
}

function initials(name: string): string {
  const parts = name.split(/\s+/).filter(Boolean)
  return (parts.slice(0, 2).map((p) => p[0]).join("") || "?").toUpperCase()
}

function Drawer({ c, onClose }: { c: CustomerView; onClose: () => void }) {
  const surface = useSurfaceHref()
  return (
    <div className="ck-drawer">
      <div className="ck-spread">
        <h3>{c.name}</h3>
        <button type="button" className="btn btn--quiet" onClick={onClose}>
          Close
        </button>
      </div>
      <dl className="ck-kv">
        <dt>Email</dt>
        <dd>
          <a href={`mailto:${c.email}`}>{c.email}</a>
        </dd>
        {c.phone && (
          <>
            <dt>Phone</dt>
            <dd>
              <a href={`tel:${c.phone}`}>{c.phone}</a>
            </dd>
          </>
        )}
        {c.city && (
          <>
            <dt>City</dt>
            <dd>{c.city}</dd>
          </>
        )}
        <dt>Orders</dt>
        <dd>
          {c.orders} · {c.spent}
          {c.refunded > 0 ? ` · ${c.refunded} refunded` : ""}
        </dd>
        {c.since && (
          <>
            <dt>Customer since</dt>
            <dd>{c.since}</dd>
          </>
        )}
        {c.numbers.length > 0 && (
          <>
            <dt>Owns</dt>
            <dd>{c.numbers.join(", ")}</dd>
          </>
        )}
      </dl>
      <div className="sh-queue">
        {c.history.map((o) => (
          <Link key={o.id} className="sh-order" style={{ gridTemplateColumns: "auto minmax(0,1fr) auto", color: "inherit", textDecoration: "none" }} href={surface(`/dashboard/shop/orders?filter=all&order=${encodeURIComponent(o.id)}`)}>
            <ShopGlyphMark glyph={o.glyph} title={o.state} small />
            <span className="who">
              <b>
                #{o.number.replace(/^CNE-/, "")} · {o.placed}
              </b>
              <span className="what">{o.items}</span>
            </span>
            <span className="amt">{o.total}</span>
          </Link>
        ))}
      </div>
    </div>
  )
}
