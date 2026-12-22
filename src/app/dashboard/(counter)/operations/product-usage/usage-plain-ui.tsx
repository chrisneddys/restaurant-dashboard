"use client"

import { Answer, BigNumber, BigNumbers, Card, Freshness, Status, Statuses } from "@/components/counter/ui"
import { plainName } from "@/lib/counter/plain-names"
import type { UsageHeadline, UsageVariance } from "@/lib/counter/adapters/product-usage"
import { FoodRows, cellText, dollarsIn, type FoodRow } from "../../ingredients/food-rows"

/**
 * Product usage made plain, shared by the desk and the phone: one sentence,
 * the gap as the one big figure, then each ingredient with what the recipes
 * say it should have cost beside what was bought. Every figure arrives
 * formatted from the product-usage adapter; nothing is worked out here but
 * the length of a bar.
 */

/** The adapter's ledger words, as an owner says them. */
const plain = (s: string) => s.replace("theoretical to compare", "recipe cost to compare").replace(/theoretical/g, "what recipes say")

const words = (delta: unknown) => (typeof delta === "string" ? plain(delta) : "")

export function UsageHead({ h }: { h: UsageHeadline }) {
  const [recipes, bought, gap, waste] = h.cells
  const matched = h.phoneCells[1]
  // The adapter's own tone: bad only when more was bought than the recipes used.
  const over = gap.deltaTone === "is-down"
  const value = String(gap.value)
  return (
    <div className="cu-stack">
      <Card label="Product usage in a sentence">
        <Answer>
          {value === "$0" ? (
            <>What you bought matches what your recipes say you used.</>
          ) : (
            <>
              You bought <b>{value} {over ? "more" : "less"}</b> than your recipes say you used.
            </>
          )}
        </Answer>
        <Freshness />
        <BigNumbers>
          <BigNumber
            label={over ? "Bought, not explained by recipes" : "Bought less than recipes say"}
            value={value}
            vs={{ change: "", tone: "flat", against: words(gap.delta) }}
          />
          <BigNumber label="Recipes say you used" value={String(recipes.value)} vs={{ change: "", tone: "flat", against: "recipes × units sold" }} />
          <BigNumber label="You bought" value={String(bought.value)} vs={{ change: "", tone: "flat", against: words(bought.delta) }} />
          <BigNumber label={String(waste.label)} value={String(waste.value)} vs={{ change: "", tone: "flat", against: words(waste.delta) }} />
        </BigNumbers>
      </Card>
      <Statuses>
        <Status tone={matched.deltaTone === "is-down" ? "warn" : "good"}>
          {matched.value === "—" ? "Nothing costed yet" : `${matched.value} of recipe cost has an ingredient`}
        </Status>
        {matched.value === "—" ? null : <Status tone="wait">{words(matched.delta)}</Status>}
      </Statuses>
    </div>
  )
}

const CAUSE: Record<string, string> = {
  "Within tolerance": "Close to plan",
  "In no recipe": "Not in any recipe",
  "Nothing bought in range": "None bought in these dates",
}

/** Planned over bought, both against the longer of the two. */
function PlanBars({ planned, bought }: { planned: string; bought: string }) {
  const p = dollarsIn(planned)
  const b = dollarsIn(bought)
  const top = Math.max(p ?? 0, b ?? 0, 1)
  return (
    <span className="pu-bars">
      <Bar kind="plan" label="Recipes" text={planned} v={p} top={top} />
      <Bar kind="real" label="Bought" text={bought} v={b} top={top} />
    </span>
  )
}

/** A side with no figure is said in words, never drawn as zero. */
function Bar({ kind, label, text, v, top }: { kind: "plan" | "real"; label: string; text: string; v: number | null; top: number }) {
  return (
    <span className="pu-bar" data-kind={kind}>
      <span>{label}</span>
      <span className="pu-bar__trk" aria-hidden="true">
        {v === null ? null : <i style={{ width: `${(100 * v) / top}%` }} />}
      </span>
      <span className="pu-bar__v">{v === null ? "none" : text}</span>
    </span>
  )
}

export function UsageRows({ v }: { v: UsageVariance }) {
  const rows = v.rows.map<FoodRow>((r) => {
    const name = cellText(r.cells.ingredient)
    const cause = cellText(r.cells.cause)
    const amount = cellText(r.cells.dollars)
    const pct = cellText(r.cells.gap)
    return {
      key: r.key,
      href: r.href,
      invoiceName: name,
      name: plainName(name),
      detail: CAUSE[cause] ?? cause,
      middle: <PlanBars planned={cellText(r.cells.theoretical)} bought={cellText(r.cells.purchased)} />,
      amount,
      note: pct === "—" ? "no plan to compare" : pct,
      tone: cause === "Within tolerance" ? undefined : amount.startsWith("+") ? "up" : "down",
    }
  })
  return <FoodRows rows={rows} label="Planned against bought, by ingredient" />
}
