"use client"

import { IntentLink as Link } from "@/components/counter/shell/intent-link"
import { useCallback, useDeferredValue, useMemo } from "react"
import { usePathname, useRouter } from "next/navigation"
import {
  DateControl,
  MenuPhoto,
  PageHead,
  Section,
  SubNav,
  useCounterTransition,
  usePageChrome,
  useSurfaceHref,
  type SwitchableStore,
} from "@/components/counter"
import { MENU_TABS } from "@/lib/counter/nav"
import { useUrlParam } from "@/components/counter/keep/use-url-param"
import { readCounterParams, writeCounterParams } from "@/lib/counter/url-state"
import { rangeLabel } from "@/lib/counter/date-range"
import { count, pct } from "@/lib/counter/format"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { ItemGlyph, MenuItemsData, MenuItemsSections } from "@/lib/counter/adapters/menu-items"
import { Fold, Tile, Tiles } from "@/components/counter/ui"
import { buildItemsPlain } from "@/lib/counter/menu-items-plain"
import { ItemsPlainView } from "./items-plain-ui"

/**
 * Menu items: the owner's menu as dishes. Tiles, then what needs the owner
 * (biggest money first), then every dish with its photo, plate cost and food
 * cost. A row opens the dish's one-screen page.
 *
 * Built from the 2026-10-27 "Menu item creation" design, in the Shop and
 * Store checks parts: the same glyphs mean the same thing on every screen.
 */

const ASK_SUGGESTIONS = [
  "Which menu items have the highest food cost?",
  "What does a Double Slider cost to make?",
  "Which dishes are missing a price?",
]

const GLYPH: Record<ItemGlyph, { cls: string; mark: string; label: string }> = {
  ok: { cls: "ck-gl--ok", mark: "✓", label: "Every price known" },
  open: { cls: "ck-gl--open", mark: "◷", label: "Needs your eye" },
  miss: { cls: "ck-gl--miss", mark: "✕", label: "Selling, no recipe" },
  up: { cls: "ck-gl--up", mark: "·", label: "Not sold in this range" },
}

function Glyph({ glyph, title, small }: { glyph: ItemGlyph; title?: string; small?: boolean }) {
  const g = GLYPH[glyph]
  return (
    <span
      className={`ck-gl ${g.cls}${small ? " ck-gl--sm" : ""}`}
      role="img"
      aria-label={title ?? g.label}
      title={title ?? g.label}
    >
      {g.mark}
    </span>
  )
}

export function CounterMenuItemsClient({
  params: paramsString,
  stores,
  today,
  sections,
}: {
  params: string
  stores: SwitchableStore[]
  today: Date
  sections: SectionSources<MenuItemsSections>
}) {
  const surface = useSurfaceHref()
  const router = useRouter()
  const pathname = usePathname()
  const params = useMemo(() => new URLSearchParams(paramsString), [paramsString])
  const counterParams = useMemo(() => readCounterParams(params, today), [params, today])

  usePageChrome({ leaf: "Items", askSuggestions: ASK_SUGGESTIONS })
  const { pending, startTransition } = useCounterTransition()

  const push = useCallback(
    (next: Parameters<typeof writeCounterParams>[1]) => {
      // The live URL, not the render's: this page's own picks (search,
      // filters) are written with replaceState and must survive a date or
      // store change.
      const qs = writeCounterParams(new URLSearchParams(window.location.search), next).toString()
      startTransition(() => {
        router.push(qs ? `${pathname}?${qs}` : pathname, { scroll: false })
      })
    },
    [params, pathname, router, startTransition],
  )

  const { range, presetId, comparisonId } = counterParams
  const storeName = stores.find((s) => s.id === counterParams.storeId)?.name ?? "All stores"

  return (
    <>
      <PageHead title="Menu items" sub={`${storeName} · ${rangeLabel(range, "custom")} · photos from chrisneddys.com`}>
        <DateControl
          presetId={presetId}
          comparisonId={comparisonId}
          range={range}
          onPreset={(id) => push({ presetId: id })}
          onComparison={(id) => push({ comparisonId: id })}
          onRange={(next) => push({ range: next })}
        />
        <Link className="btn btn--primary" href={surface("/dashboard/menu/items/new")}>
          New menu item
        </Link>
      </PageHead>
      <SubNav items={MENU_TABS.map((t) => ({ ...t, href: surface(t.href) }))} label="Menu" />

      <Section bare title="Menu items" data={sections.items} pending={pending}>
        {(d) => (
          <>
            {/* Made plain (owner's go, 2026-11-19; mock
                https://claude.ai/artifact/YNwJ7EneNdAaC7vDp4HhBe). The page as
                it was is folded below, unchanged. */}
            <ItemsPlainView p={buildItemsPlain(d)} />
            <Fold summary="Every dish as a table, as before">
              <Body data={d} />
            </Fold>
          </>
        )}
      </Section>
    </>
  )
}

function Body({ data }: { data: MenuItemsData }) {
  const surface = useSurfaceHref()
  const c = data.counts
  const foodCost = c.revenue > 0 ? c.cost / c.revenue : null
  return (
    <div style={{ display: "grid", gap: 16 }}>
      <Tiles>
        <Tile
          label="Selling, no recipe"
          value={count(c.notCosted)}
          sub={c.notCosted > 0 ? `${count(c.notCostedSold)} sold with nothing counted for food` : "Every dish that sold has a recipe"}
          bad={c.notCosted > 0}
          href="#needs"
        />
        <Tile
          label="Every price known"
          value={`${count(c.fullyCosted)} of ${count(c.sellingDishes)}`}
          sub="Dishes that sold with every line priced"
          href="#all"
        />
        <Tile label="Food cost" value={pct(foodCost)} sub="Of what dishes with a recipe sold for, after deals" />
        <Tile
          label="Prices to check"
          value={count(c.staleIngredients)}
          sub={c.staleExample ? `${c.staleExample} and others, priced 90+ days ago` : "Every ingredient priced in the last 90 days"}
          href="#needs"
        />
      </Tiles>

      <section className="sec" aria-labelledby="needs">
        <div className="mi-tools">
          <b id="needs" style={{ fontSize: "var(--t-mid)" }}>
            Needs you
          </b>
          <span className="ck-meta">
            {data.needs.length === 0 ? "Nothing waiting" : `${count(data.needs.length)} · biggest effect on food cost first`}
          </span>
        </div>
        {data.needs.length === 0 ? (
          <p className="mi-empty">Every dish that sold has a recipe and recent prices.</p>
        ) : (
          <div className="mi-needs">
            {data.needs.map((n) => (
              <div className="mi-need" key={n.key}>
                <Glyph glyph={n.glyph} />
                <MenuPhoto frame={n.photo} alt={n.title} />
                <Link className="who" href={surface(n.act.href)}>
                  <b>{n.title}</b>
                  <span className="ck-mono">{n.sub}</span>
                </Link>
                <span className="what">{n.what}</span>
                <span className="amt">{n.amount}</span>
                <Link className={`btn${n.glyph === "miss" ? " btn--primary" : ""}`} href={surface(n.act.href)}>
                  {n.act.label}
                </Link>
              </div>
            ))}
          </div>
        )}
      </section>

      <AllItems data={data} />

      <div className="ck-legend">
        {(["ok", "open", "miss", "up"] as const).map((g) => (
          <span key={g}>
            <Glyph glyph={g} small />
            {GLYPH[g].label}
          </span>
        ))}
      </div>
    </div>
  )
}

function AllItems({ data }: { data: MenuItemsData }) {
  const surface = useSurfaceHref()
  // In the URL so leaving and coming back keeps them.
  const [rawCategory, setRawCategory] = useUrlParam("cat", "")
  const category = rawCategory === "" ? null : rawCategory
  const setCategory = (c: string | null) => setRawCategory(c ?? "")
  const [search, setSearch] = useUrlParam("q", "", 300)
  const query = useDeferredValue(search).trim().toLowerCase()
  const rows = data.items.filter(
    (r) => (!category || r.category === category) && (!query || r.name.toLowerCase().includes(query)),
  )

  return (
    <section className="sec" aria-labelledby="all">
      <div className="mi-tools">
        <b id="all" style={{ fontSize: "var(--t-mid)" }}>
          All {count(data.items.length)} dishes
        </b>
        <div className="mi-chips" role="group" aria-label="Filter by group">
          <button type="button" className="mi-chip" aria-pressed={category === null} onClick={() => setCategory(null)}>
            All
          </button>
          {data.categories.map((cat) => (
            <button
              type="button"
              key={cat}
              className="mi-chip"
              aria-pressed={category === cat}
              onClick={() => setCategory(cat)}
            >
              {cat}
            </button>
          ))}
        </div>
        <input
          className="mi-search"
          type="search"
          placeholder="Find a dish"
          aria-label="Find a dish"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>
      <div className="mi-wrap">
        <table className="mi-tbl">
          <thead>
            <tr>
              <th aria-label="Status" />
              <th>Dish</th>
              <th className="num">Avg price</th>
              <th className="num">Costs to make</th>
              <th>Food cost</th>
              <th className="num">You keep</th>
              <th className="num">Sold</th>
              <th className="num">Names on the register</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={8} className="mi-empty">
                  No dish matches.
                </td>
              </tr>
            ) : (
              rows.map((r) => (
                <tr key={r.id}>
                  <td data-cell="glyph">
                    <Glyph glyph={r.glyph} title={r.why} small />
                  </td>
                  <td data-cell="dish">
                    <Link className="mi-dish" href={surface(r.href)}>
                      <MenuPhoto frame={r.photo} alt={r.name} />
                      <span>
                        <b>{r.name}</b>
                        <span className="ck-meta">{r.category}</span>
                      </span>
                    </Link>
                  </td>
                  <td className="num" data-label="Avg price">{r.avgPrice}</td>
                  <td className="num" data-label="Costs to make">{r.plateCost}</td>
                  <td data-label="Food cost">
                    <span className="mi-bar" aria-hidden="true">
                      <i
                        className={r.foodCostPct != null && r.foodCostPct > 0.35 ? "hi" : undefined}
                        style={{ width: `${Math.min(100, (r.foodCostPct ?? 0) * 200)}%` }}
                      />
                    </span>
                    {r.foodCost}
                  </td>
                  <td className="num" data-cell="keep" data-label="You keep">
                    <b>{r.keep}</b>
                  </td>
                  <td className="num" data-label="Sold">{r.soldLabel}</td>
                  <td className="num" data-label="Names on the register">{count(r.posNames)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </section>
  )
}
