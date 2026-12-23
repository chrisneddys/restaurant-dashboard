"use client"

import { useState, type CSSProperties } from "react"
import { IntentLink as Link } from "@/components/counter/shell/intent-link"
import { useSearchParams } from "next/navigation"
import { MenuPhoto, useSurfaceHref } from "@/components/counter"
import { Answer, Card } from "@/components/counter/ui"
import { ingredientPhoto } from "@/lib/counter/ingredient-photos"
import { unitCost } from "@/lib/counter/format"
import { PRICE_ROWS, type IngredientsPlain } from "@/lib/counter/ingredients-plain"
import { PriceLine, PriceSpark } from "./ingredients-charts"
import { showPrice } from "./ingredients-plain-ui"

/**
 * Prices: one ingredient's 12-week line on top (the one picked on Summary,
 * named in the address as `?item=`), then everything dearer or cheaper than
 * its usual price, 8 rows before "Show all".
 */
export function IngredientsPricesTab({ p }: { p: IngredientsPlain }) {
  // Keyed on the asked item: the panel mounts hidden before anything is
  // picked, so a pick from Summary must reset the side and "Show all".
  const asked = useSearchParams().get("item")
  return <PricesBody key={asked ?? ""} p={p} asked={asked} />
}

function PricesBody({ p, asked }: { p: IngredientsPlain; asked: string | null }) {
  const all = [...p.up, ...p.down]
  const chosen = all.find((m) => m.id === asked) ?? p.movers[0] ?? all[0]
  const [dir, setDir] = useState<"up" | "down">(chosen && !chosen.up ? "down" : "up")
  const [more, setMore] = useState(false)
  const href = useSurfaceHref()
  if (!chosen) {
    return (
      <Card>
        <Answer>No ingredient has enough invoices yet to draw its price.</Answer>
      </Card>
    )
  }
  const list = dir === "up" ? p.up : p.down
  const shown = more ? list : list.slice(0, PRICE_ROWS)
  const labels = weekLabels(p)
  return (
    <>
      <Card className="ig-detail" key={chosen.id}>
        <MenuPhoto frame={ingredientPhoto(chosen.invoiceName)} alt={chosen.name} size="full" className="ig-photo ig-detail__ph" />
        <div className="ig-detail__body">
          <div>
            <h3 className="ig-detail__nm">{chosen.name}</h3>
            <p className="ig-detail__sub">
              On bills: {chosen.invoiceName} · in {chosen.recipes} {chosen.recipes === 1 ? "recipe" : "recipes"} ·{" "}
              <Link href={href(`/dashboard/ingredients/${chosen.id}`)}>Open</Link>
            </p>
          </div>
          <div className="ig-facts">
            <div>
              <b>{unitCost(chosen.now)}</b>
              <small>a {chosen.unit} now</small>
            </div>
            <div>
              <b className={chosen.up ? "is-up" : "is-down"}>{chosen.pctText}</b>
              <small>against the usual {unitCost(chosen.usual)}</small>
            </div>
            <div>
              <b className={chosen.up ? "is-up" : "is-down"}>{chosen.impactText}</b>
              <small>a month · {chosen.bought}</small>
            </div>
          </div>
          <PriceLine
            series={chosen.series}
            usual={chosen.usual}
            up={chosen.up}
            labels={labels}
            money={(v) => unitCost(v)}
            label={`${chosen.name}, price a ${chosen.unit} each week for 12 weeks. Now ${chosen.nowText}, usual ${chosen.usualText}.`}
          />
        </div>
      </Card>
      <Card>
        <div className="ig-listhead">
          <div className="ig-seg" role="group" aria-label="Show prices" data-dir={dir}>
            <span className="ig-seg__knob" aria-hidden="true" />
            <button type="button" aria-pressed={dir === "up"} onClick={() => setDir("up")}>
              Going up · {p.up.length}
            </button>
            <button type="button" aria-pressed={dir === "down"} onClick={() => setDir("down")}>
              Coming down · {p.down.length}
            </button>
          </div>
          <span className="ig-note">12 weeks · the money is for a month, at what you bought in the last 30 days</span>
        </div>
        <ul className="ig-prices" key={dir}>
          {shown.map((m, i) => (
            <li key={m.id}>
              <button
                type="button"
                className="ig-pr"
                aria-pressed={m.id === chosen.id}
                style={{ "--i": i } as CSSProperties}
                onClick={() => showPrice(m.id)}
                aria-label={m.ariaLabel}
              >
                <MenuPhoto frame={ingredientPhoto(m.invoiceName)} alt="" className="ig-photo ig-pr__ph" />
                <span className="ig-pr__nm">
                  {m.name}
                  <small>{m.pctText} against usual</small>
                </span>
                <span className="ig-pr__sp">
                  <PriceSpark series={m.series} up={m.up} width={120} height={30} />
                </span>
                <span className="ig-pr__now">
                  {unitCost(m.now)}
                  <small>a {m.unit}</small>
                </span>
                <span className={`ig-pr__mo ${m.up ? "is-up" : "is-down"}`}>
                  {m.impactText}
                  <small>a month</small>
                </span>
              </button>
            </li>
          ))}
        </ul>
        {list.length === 0 ? <p className="ig-note">Nothing is {dir === "up" ? "dearer" : "cheaper"} than usual by more than 2%.</p> : null}
        <p className="ig-note">
          {p.heldCount > 0 ? `${p.heldCount} more held their usual price. ` : ""}
          {list.length > PRICE_ROWS ? (
            <button type="button" className="ig-more" onClick={() => setMore(!more)}>
              {more ? "Show fewer" : `Show all ${list.length}`}
            </button>
          ) : null}
        </p>
      </Card>
    </>
  )
}

/** "Sep 7" … for each of the 12 weeks, from the spend bars (same weeks, same day). */
const weekLabels = (p: IngredientsPlain) => p.weeks.map((w) => w.label)
