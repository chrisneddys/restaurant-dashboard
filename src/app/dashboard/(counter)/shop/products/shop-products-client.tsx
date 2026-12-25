"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { Section, useCounterTransition, usePageChrome, useSurfaceHref } from "@/components/counter"
import { createShopProduct, saveShopProduct, setShopProductStatus, setShopProductStock } from "@/lib/counter/actions/shop"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { ProductEdit, ProductLine, ProductsData, ProductsSections, StockView } from "@/lib/counter/adapters/shop"
import { OutcomeLine, ShopHead, useShopAction } from "../shop-ui"
import { Status, Tabs, type StatusTone } from "@/components/counter/ui"
import { confirmLeave, useLeaveGuard } from "@/components/counter/keep/use-leave-guard"

/**
 * Shop — Products. One open row per product: a big photo, the name and
 * price, and a bar of the run (sold, held, set aside, left). A counted
 * product's stock is set in the row. One product opens beside the list (above
 * it on a phone) for its words, price and status. Photos, numbered-edition runs and SEO stay on
 * the site's own editor for now, linked from the drawer.
 */
export function ShopProductsClient({ sections }: { sections: SectionSources<ProductsSections> }) {
  usePageChrome({ leaf: "Products" })
  const { pending } = useCounterTransition()
  return (
    <>
      <ShopHead sub="What's for sale on chrisneddys.com" />
      {/* `keep`: a stock save beside the open product must not wipe its form. */}
      <Section keep bare title="Products" data={sections.products} pending={pending}>
        {(d) => <Products data={d} />}
      </Section>
    </>
  )
}

function useGo() {
  const surface = useSurfaceHref()
  const router = useRouter()
  const { startTransition } = useCounterTransition()
  return (q: Record<string, string | null>) => {
    if (!confirmLeave()) return
    const sp = new URLSearchParams(window.location.search)
    for (const [k, v] of Object.entries(q)) {
      if (v === null) sp.delete(k)
      else sp.set(k, v)
    }
    const qs = sp.toString()
    startTransition(() => router.push(surface(qs ? `/dashboard/shop/products?${qs}` : "/dashboard/shop/products"), { scroll: false }))
  }
}

function Products({ data }: { data: ProductsData }) {
  const go = useGo()
  const [adding, setAdding] = useState(false)
  return (
    <div className="sh-page">
      <div className="ck-spread">
        <Tabs
          label="Show"
          items={[
            { key: "rack", label: "On the rack" },
            { key: "archived", label: "Archived" },
          ]}
          active={data.archived ? "archived" : "rack"}
          onSelect={(k) => go({ archived: k === "archived" ? "1" : null, product: null })}
        />
        <button type="button" className={adding ? "btn" : "btn btn--primary"} onClick={() => setAdding((v) => !v)}>
          {adding ? "Cancel" : "New product"}
        </button>
      </div>
      {adding && <NewProduct onCreated={(id) => { setAdding(false); go({ archived: null, product: id }) }} />}
      <div className={data.selected ? "ck-split sh-split" : "sh-one"}>
        <div className="sh-rack">
          {data.rows.length === 0 && <p className="sh-empty">{data.archived ? "Nothing archived." : "No products yet."}</p>}
          {data.rows.map((p) => (
            <Row key={p.id} p={p} selected={data.selected?.id === p.id} onOpen={() => go({ product: p.id })} />
          ))}
        </div>
        {data.selected && (
          <Editor key={data.selected.id} p={data.selected} onClose={() => go({ product: null })} />
        )}
      </div>
    </div>
  )
}

const STAGE_TONE: Record<string, StatusTone> = { Live: "good", Draft: "wait", Archived: "off" }

function Row({ p, selected, onOpen }: { p: ProductLine; selected: boolean; onOpen: () => void }) {
  return (
    <article className={`sh-prod${selected ? " sh-prod--sel" : ""}`}>
      {p.thumb ? <img className="sh-prod__pic" src={p.thumb} alt="" loading="lazy" /> : <span className="sh-prod__pic sh-prod__pic--none" aria-hidden>{p.name.charAt(0)}</span>}
      <div className="sh-prod__in">
        <div className="sh-prod__top">
          {/* The name's button covers the row; the stock box sits above it. */}
          <button type="button" className="sh-prod__open" onClick={onOpen} aria-pressed={selected}>
            {p.name}
          </button>
          <span className="sh-prod__price">{p.price}</span>
        </div>
        <Status tone={STAGE_TONE[p.stage] ?? "off"} plain>
          {p.stage}
        </Status>
        <Stock productId={p.id} stock={p.stock} />
      </div>
    </article>
  )
}

/** A numbered run drawn to scale: every piece is sold, in a cart, set aside or left. */
function RunBar({ s }: { s: Extract<StockView, { mode: "edition" }> }) {
  const parts = [
    { key: "sold", n: s.sold, label: "sold" },
    { key: "reserved", n: s.reserved, label: "being bought" },
    { key: "aside", n: s.setAside, label: "set aside" },
    { key: "left", n: s.available, label: "left" },
  ].filter((x) => x.n > 0)
  return (
    <div className="sh-run">
      <b className={s.low ? "sh-low" : undefined}>{s.label}</b>
      <div className="sh-run__bar" aria-hidden>
        {parts.map((x) => (
          <i key={x.key} data-part={x.key} style={{ flexGrow: x.n }} />
        ))}
      </div>
      <ul>
        {parts.map((x) => (
          <li key={x.key} data-part={x.key}>
            {x.n} {x.label}
          </li>
        ))}
      </ul>
    </div>
  )
}

/** A count is set in the row; an edition's numbers and an uncounted item only say where they stand. */
function Stock({ productId, stock }: { productId: string; stock: StockView }) {
  // Only what was typed: with `keep` the row outlives a reload, and an untouched
  // box must follow the count, or Save would put sold stock back.
  const [typed, setTyped] = useState<string | null>(null)
  const { busy, outcome, run } = useShopAction()
  if (stock.mode === "edition") return <RunBar s={stock} />
  if (stock.mode === "untracked") return <span className="ck-meta">{stock.label}</span>
  const value = typed ?? String(stock.count)
  const n = Number(value)
  const changed = typed !== null && value !== "" && Number.isInteger(n) && n >= 0 && n !== stock.count
  return (
    <form
      className="sh-stock"
      onSubmit={(e) => {
        e.preventDefault()
        if (changed) run(() => setShopProductStock({ productId, count: n }), () => setTyped(null))
      }}
    >
      <input
        className={`ck-input${stock.low ? " sh-low" : ""}`}
        inputMode="numeric"
        aria-label="In stock"
        value={value}
        onChange={(e) => setTyped(e.target.value.replace(/\D/g, "").slice(0, 6))}
      />
      {changed && (
        <button aria-busy={busy || undefined} type="submit" className="btn" disabled={busy}>
          Save
        </button>
      )}
      <span className={stock.low ? "sh-low" : "ck-meta"}>{stock.label}</span>
      <OutcomeLine outcome={outcome} />
    </form>
  )
}

function NewProduct({ onCreated }: { onCreated: (id: string) => void }) {
  const [name, setName] = useState("")
  const { busy, outcome, run } = useShopAction()
  return (
    <form
      className="sh-form"
      onSubmit={(e) => {
        e.preventDefault()
        run(() => createShopProduct({ name }), (r) => {
          const id = (r as { id?: string }).id
          if (id) onCreated(id)
        })
      }}
    >
      <div className="row">
        <label className="ck-field">
          <span className="ck-mono">Working name · only you see this</span>
          <input className="ck-input" value={name} onChange={(e) => setName(e.target.value)} required autoFocus maxLength={120} />
        </label>
        <button type="submit" className="btn btn--primary" disabled={busy || !name.trim()}>
          {busy ? "Creating…" : "Create draft"}
        </button>
      </div>
      <span className="ck-meta">
        It starts as a draft. Add photos on the site&apos;s editor, then put it live here. <OutcomeLine outcome={outcome} />
      </span>
    </form>
  )
}

function dollars(cents: number): string {
  return (cents / 100).toFixed(2)
}

function Editor({ p, onClose }: { p: ProductEdit; onClose: () => void }) {
  const saved = {
    displayName1: p.displayName1,
    displayName2: p.displayName2,
    eyebrow: p.eyebrow,
    description: p.description,
    price: dollars(p.priceCents),
    perOrderLimit: String(p.perOrderLimit),
  }
  // Only the boxes that were typed in: the rest follow what is saved.
  const [typed, setTyped] = useState<Partial<typeof saved>>({})
  const v = { ...saved, ...typed }
  const save = useShopAction()
  const status = useShopAction()
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setTyped((x) => ({ ...x, [k]: e.target.value }))

  const priceCents = Math.round(Number(v.price) * 100)
  const limit = Number(v.perOrderLimit)
  const diff = {
    displayName1: v.displayName1.trim() !== p.displayName1 ? v.displayName1.trim() : undefined,
    displayName2: v.displayName2.trim() !== p.displayName2 ? v.displayName2.trim() : undefined,
    eyebrow: v.eyebrow.trim() !== p.eyebrow ? v.eyebrow.trim() : undefined,
    description: v.description.trim() !== p.description ? v.description.trim() : undefined,
    priceCents: Number.isFinite(priceCents) && priceCents !== p.priceCents ? priceCents : undefined,
    perOrderLimit: Number.isInteger(limit) && limit !== p.perOrderLimit ? limit : undefined,
  }
  const dirty = Object.values(diff).some((x) => x !== undefined)
  useLeaveGuard(dirty)
  const badPrice = !/^\d+(\.\d{1,2})?$/.test(v.price.trim())

  return (
    <div className="ck-drawer">
      <div className="ck-spread">
        <h3>{p.name}</h3>
        <button type="button" className="btn btn--quiet" onClick={onClose}>
          Close
        </button>
      </div>
      {p.photos.length > 0 && (
        <div className="sh-photos">
          {p.photos.slice(0, 4).map((ph) => (
            <img key={ph.id} src={ph.url} alt={ph.alt} loading="lazy" />
          ))}
        </div>
      )}
      <dl className="ck-kv">
        <dt>Status</dt>
        <dd>{p.stage}{p.publishedAt ? ` · since ${p.publishedAt}` : ""}</dd>
        <dt>Stock</dt>
        <dd className={p.stock.mode !== "untracked" && p.stock.low ? "sh-low" : ""}>{p.stock.label}</dd>
        {p.sku && (
          <>
            <dt>SKU</dt>
            <dd className="ck-mono">{p.sku}</dd>
          </>
        )}
      </dl>
      <div className="ck-row">
        {p.moves.map((m) => (
          <button
            key={m.to}
            type="button"
            className={`btn${m.primary ? " btn--primary" : " btn--quiet"}`}
            disabled={status.busy || dirty}
            onClick={() => status.run(() => setShopProductStatus({ productId: p.id, status: m.to }))}
          >
            {m.label}
          </button>
        ))}
        {dirty && <span className="ck-meta">Save your changes first.</span>}
        <OutcomeLine outcome={status.outcome} />
      </div>

      <form
        style={{ display: "grid", gap: 10 }}
        onSubmit={(e) => {
          e.preventDefault()
          if (badPrice) return
          save.run(() => saveShopProduct({ productId: p.id, ...diff }), () => setTyped({}))
        }}
      >
        <label className="ck-field">
          <span className="ck-mono">Name, line 1</span>
          <input className="ck-input" value={v.displayName1} onChange={set("displayName1")} maxLength={80} />
        </label>
        <label className="ck-field">
          <span className="ck-mono">Name, line 2</span>
          <input className="ck-input" value={v.displayName2} onChange={set("displayName2")} maxLength={80} />
        </label>
        <label className="ck-field">
          <span className="ck-mono">Small line above the name</span>
          <input className="ck-input" value={v.eyebrow} onChange={set("eyebrow")} maxLength={80} />
        </label>
        <div className="ck-row">
          <label className="ck-field" style={{ flex: 1 }}>
            <span className="ck-mono">Price, $</span>
            <input className={`ck-input${badPrice ? " ck-input--empty" : ""}`} inputMode="decimal" value={v.price} onChange={set("price")} />
          </label>
          <label className="ck-field" style={{ flex: 1 }}>
            <span className="ck-mono">Most per order</span>
            <input className="ck-input" inputMode="numeric" value={v.perOrderLimit} onChange={set("perOrderLimit")} />
          </label>
        </div>
        <label className="ck-field">
          <span className="ck-mono">Description</span>
          <textarea className="ck-input" value={v.description} onChange={set("description")} maxLength={4000} />
        </label>
        <div className="ck-row">
          <button aria-busy={save.busy || undefined} type="submit" className="btn btn--primary" disabled={!dirty || badPrice || save.busy}>
            Save
          </button>
          <OutcomeLine outcome={badPrice ? { ok: false, text: "Price is dollars and cents, like 32.00" } : save.outcome} />
        </div>
      </form>

      <div className="ck-row">
        {p.storeUrl && (
          <a className="btn btn--quiet" href={p.storeUrl} target="_blank" rel="noreferrer">
            See it on the shop
          </a>
        )}
        {p.editUrl && (
          <a className="btn btn--quiet" href={p.editUrl} target="_blank" rel="noreferrer">
            Photos and edition run
          </a>
        )}
      </div>
    </div>
  )
}
