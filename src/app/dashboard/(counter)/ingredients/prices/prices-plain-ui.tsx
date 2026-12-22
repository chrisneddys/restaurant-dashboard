"use client"

import { Answer, BigNumber, BigNumbers, Card, Freshness } from "@/components/counter/ui"
import { plainName } from "@/lib/counter/plain-names"
import type { PriceHeadline, PriceMovers } from "@/lib/counter/adapters/prices"
import { FoodRows, cellText, dollarsIn, type FoodRow } from "../food-rows"

/**
 * Ingredient prices made plain, shared by the desk and the phone: what the
 * moves add up to, then every ingredient that moved, dearest first. The
 * figures arrive formatted from the prices adapter; only a bar's length is
 * worked out here.
 */

/** "8.7% · ground beef fine grnd" as its two halves, or null for "nothing rose". */
function moverOf(delta: unknown): { pct: string; name: string } | null {
  if (typeof delta !== "string") return null
  const at = delta.indexOf(" · ")
  return at < 0 ? null : { pct: delta.slice(0, at), name: plainName(delta.slice(at + 3)) }
}

export function PricesHead({ h }: { h: PriceHeadline }) {
  const [net, worst, best, packs] = h.cells
  const saving = String(net.label).endsWith("saving")
  const up = moverOf(worst.delta)
  const down = moverOf(best.delta)
  return (
    <Card label="Ingredient prices in a sentence">
      <Answer>
        Price moves are {saving ? "saving" : "costing"} you <b>{String(net.value)}</b> over 30 days.
        {up ? ` ${up.name} costs you the most, ${String(worst.value)} more.` : " Nothing went up."}
        {down ? ` ${down.name} saves you the most, ${String(best.value)}.` : ""}
      </Answer>
      <Freshness />
      <BigNumbers>
        <BigNumber label={String(net.label)} value={String(net.value)} vs={{ change: "", tone: "flat", against: String(net.delta) }} />
        <BigNumber
          label="Costs you most"
          value={up ? String(worst.value) : null}
          vs={{ change: up ? `▲ ${up.pct}` : "", tone: "down", against: up?.name ?? String(worst.delta) }}
        />
        <BigNumber
          label="Saves you most"
          value={down ? String(best.value) : null}
          vs={{ change: down ? `▼ ${down.pct.replace("-", "")}` : "", tone: "up", against: down?.name ?? String(best.delta) }}
        />
        <BigNumber label="Pack size varies" value={String(packs.value)} vs={{ change: "", tone: "flat", against: String(packs.delta).replace("SKU", "product") }} />
      </BigNumbers>
    </Card>
  )
}

export function PriceRows({ m }: { m: PriceMovers }) {
  const top = Math.max(1, ...m.allRows.map((r) => dollarsIn(cellText(r.cells.costs)) ?? 0))
  const rows = m.allRows.map<FoodRow>((r) => {
    const name = cellText(r.cells.ingredient)
    const costs = cellText(r.cells.costs)
    const move = cellText(r.cells.move)
    const volume = cellText(r.cells.volume)
    const recipes = cellText(r.cells.recipes)
    // money() brackets a negative: this move saves.
    const saves = costs.startsWith("(")
    const packs = typeof r.cells.ingredient === "object"
    const amount = costs.replace(/[()]/g, "")
    return {
      key: r.key,
      href: r.href,
      invoiceName: name,
      name: plainName(name),
      detail: [
        `${volume} in 30 days`,
        recipes === "none" ? "in no recipe" : `${recipes} ${recipes === "1" ? "recipe" : "recipes"}`,
        ...(packs ? ["pack size varies"] : []),
      ].join(" · "),
      middle: (
        <span className="pm">
          <span className="pm__was">
            {cellText(r.cells.median)} <span aria-hidden="true">→</span>
            <span className="sr-only">to</span> <b>{cellText(r.cells.latest)}</b>
          </span>
          <span className="pm__trk" aria-hidden="true">
            <i data-tone={saves ? "down" : "up"} style={{ width: `${(100 * (dollarsIn(costs) ?? 0)) / top}%` }} />
          </span>
        </span>
      ),
      amount: amount === "$0" ? amount : `${saves ? "−" : "+"}${amount}`,
      note: move.startsWith("-") ? `▼ ${move.slice(1)}` : `▲ ${move}`,
      tone: saves ? "down" : "up",
    }
  })
  return <FoodRows rows={rows} label="Price moves, by what they cost you" />
}
