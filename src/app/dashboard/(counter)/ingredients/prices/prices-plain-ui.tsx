"use client"

import { Answer, BigNumber, BigNumbers, Card, Freshness } from "@/components/counter/ui"
import type { PriceHeadline, PriceMovers } from "@/lib/counter/adapters/prices"
import { FoodRows, type FoodRow } from "../food-rows"

/**
 * Ingredient prices made plain, shared by the desk and the phone: what the
 * moves add up to, then every ingredient that moved, dearest first. The
 * figures arrive formatted from the prices adapter; only a bar's length is
 * worked out here.
 */

export function PricesHead({ h }: { h: PriceHeadline }) {
  const { worst, best } = h
  return (
    <Card label="Ingredient prices in a sentence">
      <Answer>
        Price moves are {h.saving ? "saving" : "costing"} you <b>{h.net}</b> a month.
        {worst ? ` ${worst.name} costs you the most, ${worst.amount} more.` : " Nothing went up."}
        {best ? ` ${best.name} saves you the most, ${best.amount}.` : ""}
      </Answer>
      <Freshness />
      <BigNumbers>
        <BigNumber label={h.saving ? "Saved" : "Extra cost"} value={h.net} vs={{ change: "", tone: "flat", against: "a month, at what you buy now" }} />
        <BigNumber label="Costs you most" value={worst?.amount ?? null} vs={{ change: worst ? `▲ ${worst.pct}` : "", tone: "down", against: worst?.name ?? "Nothing went up" }} />
        <BigNumber label="Saves you most" value={best?.amount ?? null} vs={{ change: best ? `▼ ${best.pct}` : "", tone: "up", against: best?.name ?? "Nothing went down" }} />
        <BigNumber label="Case size changed" value={String(h.packs.n)} vs={{ change: "", tone: "flat", against: `of ${h.packs.of} items` }} />
      </BigNumbers>
    </Card>
  )
}

export function PriceRows({ m }: { m: PriceMovers }) {
  const top = Math.max(1, ...m.rows.map((r) => r.dollars))
  const rows = m.rows.map<FoodRow>((r) => ({
    key: r.key,
    href: r.href,
    invoiceName: r.invoiceName,
    name: r.name,
    detail: `${r.bought} in 30 days · ${r.recipes}${r.packVaries ? " · case size changed" : ""}`,
    middle: (
      <span className="pm">
        <span className="pm__was">{r.change}<small>{r.pct}</small></span>
        <span className="pm__trk" aria-hidden="true">
          <i data-tone={r.up ? "up" : "down"} style={{ width: `${(100 * r.dollars) / top}%` }} />
        </span>
      </span>
    ),
    amount: r.amount,
    note: r.amountNote,
    tone: r.up ? "up" : "down",
  }))
  return <FoodRows rows={rows} label="Price moves, by what they cost you" />
}
