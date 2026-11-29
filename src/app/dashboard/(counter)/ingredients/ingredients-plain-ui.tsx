"use client"

import { useState, type CSSProperties } from "react"
import { MenuPhoto, useSurfaceHref } from "@/components/counter"
import {
  Answer,
  BigNumber,
  BigNumbers,
  Button,
  Card,
  Freshness,
  NeedsYou,
  Status,
  Statuses,
  WeekBars,
  openTab,
} from "@/components/counter/ui"
import { ingredientPhoto } from "@/lib/counter/ingredient-photos"
import { unitCost } from "@/lib/counter/format"
import type { IngredientsPlain, PlainMover } from "@/lib/counter/ingredients-plain"
import { CostRing, PriceSpark, SpendRing } from "./ingredients-charts"

/**
 * Ingredients made plain, shared by the desk and the phone (mock
 * https://claude.ai/artifact/XKRkNUFwGHJEDV3bZm8REB). Every figure and word
 * arrives from `ingredients-plain.ts`; this file only lays it out.
 *
 * The Prices tab is `ingredients-prices-tab.tsx`, Pantry and Spend are
 * `ingredients-pantry-spend.tsx`.
 *
 * Page layout (DESIGN.md): the question is "what are my ingredients costing
 * me, and what changed?". The head answers it; five tabs (Summary, Prices,
 * Pantry, Spend, Fix) as links with `?tab=`; lists stop at 8 rows or 16
 * cards with "Show all"; no fold holds a page.
 */

/** The head: the sentence, the costed ring, 30 days of supplies, status in words. */
export function IngredientsPlainHead({ p }: { p: IngredientsPlain }) {
  return (
    <Card label="Ingredients in a sentence" className="ig-head">
      <CostRing costed={p.ring.costed} total={p.ring.total} />
      <div className="ig-head__body">
        <Answer>{p.sentence}</Answer>
        <BigNumbers>
          <BigNumber label={p.big.label} value={p.big.value} vs={p.big.vs} missing={p.big.missing} />
        </BigNumbers>
        <Freshness />
        <Statuses>
          {p.statuses.map((s) => (
            <Status key={s.text} tone={s.tone}>
              {s.text}
            </Status>
          ))}
        </Statuses>
      </div>
    </Card>
  )
}

/** Opens Prices on one ingredient: the address carries it, so back and a shared link keep it. */
export function showPrice(id: string) {
  const url = new URL(window.location.href)
  url.searchParams.set("item", id)
  window.history.replaceState(null, "", `${url.pathname}${url.search}`)
  openTab("prices")
}

function MoverCard({ m, i }: { m: PlainMover; i: number }) {
  return (
    <button type="button" className="ig-mv" style={{ "--i": i } as CSSProperties} onClick={() => showPrice(m.id)} aria-label={m.ariaLabel}>
      <span className="ig-mv__ph">
        <MenuPhoto frame={ingredientPhoto(m.invoiceName)} alt="" size="full" className="ig-photo" />
        <span className={`ig-chip ${m.up ? "is-up" : "is-down"}`}>{m.pctText}</span>
      </span>
      <span className="ig-mv__b">
        <span className="ig-mv__nm">{m.name}</span>
        <PriceSpark series={m.series} up={m.up} />
        <span className={`ig-mv__money ${m.up ? "is-up" : "is-down"}`}>
          {m.impactText}
          <small> a month</small>
        </span>
        <span className="ig-mv__sub">
          {m.nowText} · usual {unitCost(m.usual)}
        </span>
      </span>
    </button>
  )
}

export function IngredientsSummaryTab({ p }: { p: IngredientsPlain }) {
  const [week, setWeek] = useState<string | null>(null)
  const picked = p.weeks.find((w) => w.key === week)
  return (
    <>
      {p.movers.length > 0 ? (
        <Card caption="Biggest price moves against the usual price · tap one">
          <div className="ig-movers">
            {p.movers.map((m, i) => (
              <MoverCard key={m.id} m={m} i={i} />
            ))}
          </div>
        </Card>
      ) : null}
      <div className="ig-pair">
        <div className="ig-stack">
          <WeekBars
            title="Supplies each week"
            weeks={p.weeks.map((w) => ({ ...w, selected: w.key === week }))}
            onPick={(k) => setWeek(k === week ? null : k)}
          />
          <p className="ig-note">{picked ? picked.ariaLabel : p.weeksNote}</p>
        </div>
        {p.mix.length > 0 ? (
          <Card caption="Where the money went, last 30 days">
            <SpendRing mix={p.mix} total={p.mixTotal} />
          </Card>
        ) : null}
      </div>
      {p.fixes.length > 0 ? (
        <NeedsYou
          groups={p.fixes.map((f) => ({
            key: f.key,
            what: f.what,
            why: f.why,
            action: (
              <Button variant="primary" onClick={() => openTab("fix")}>
                Open Fix
              </Button>
            ),
          }))}
        />
      ) : null}
    </>
  )
}

/** What the Fix tab leads with: the same three groups the Summary's Needs you folds. */
export function IngredientsFixList({ p }: { p: IngredientsPlain }) {
  if (p.fixes.length === 0) {
    return (
      <Card>
        <Answer>Nothing to fix: every invoice line is matched and every ingredient has a cost.</Answer>
      </Card>
    )
  }
  return (
    <Card caption="To fix">
      <ul className="ig-fixes">
        {p.fixes.map((f) => (
          <li key={f.key} data-tone={f.tone}>
            <b>{f.what}</b>
            <span>{f.why}</span>
          </li>
        ))}
      </ul>
    </Card>
  )
}

