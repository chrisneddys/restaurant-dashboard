"use client"

import { useState, type CSSProperties } from "react"
import { IntentLink as Link } from "@/components/counter/shell/intent-link"
import { MenuPhoto, useSurfaceHref } from "@/components/counter"
import { BarRows, Card } from "@/components/counter/ui"
import { useReducedMotion } from "@/components/counter/motion/use-reduced-motion"
import { ingredientPhoto } from "@/lib/counter/ingredient-photos"
import { PANTRY_CARDS, type IngredientsPlain } from "@/lib/counter/ingredients-plain"
import { FlowMap } from "./ingredients-charts"

/** Pantry (photo cards, cost per use, group chips) and Spend (the map, by store, by vendor). */
export function IngredientsPantryTab({ p }: { p: IngredientsPlain }) {
  const [group, setGroup] = useState("All")
  const [all, setAll] = useState(false)
  const href = useSurfaceHref()
  // The picked group's cards come first, so a group past the first 16 is not
  // hidden behind "Show all"; the rest stay, faded.
  const ordered = group === "All" ? p.pantry : [...p.pantry.filter((x) => x.group === group), ...p.pantry.filter((x) => x.group !== group)]
  const shown = all ? ordered : ordered.slice(0, PANTRY_CARDS)
  return (
    <Card caption="What each ingredient costs per use · bars show how many recipes use it">
      <div className="ig-chips" role="group" aria-label="Group">
        {["All", ...p.groups].map((g) => (
          <button key={g} type="button" aria-pressed={g === group} onClick={() => setGroup(g)}>
            {g}
          </button>
        ))}
      </div>
      <ul className="ig-pantry">
        {shown.map((x, i) => (
          <li key={x.id} className="ig-pi" data-dim={group !== "All" && group !== x.group ? "true" : undefined} style={{ "--i": i } as CSSProperties}>
            <Link href={href(`/dashboard/ingredients/${x.id}`)} className="ig-pi__a">
              <MenuPhoto frame={ingredientPhoto(x.invoiceName)} alt="" size="full" className="ig-photo" />
              <span className="ig-pi__b">
                <span className="ig-pi__nm">{x.name}</span>
                <span className="ig-pi__c">{x.costText}</span>
                <span className="ig-pi__u" aria-label={`In ${x.recipes} ${x.recipes === 1 ? "recipe" : "recipes"}`}>
                  {Array.from({ length: 6 }, (_, j) => (
                    <i key={j} data-on={j < Math.min(x.recipes, 6) ? "true" : undefined} style={{ "--j": j } as CSSProperties} />
                  ))}
                </span>
                <span className="ig-pi__r">
                  in {x.recipes} {x.recipes === 1 ? "recipe" : "recipes"}
                </span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
      {p.pantry.length > PANTRY_CARDS ? (
        <button type="button" className="ig-more" onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show all ${p.pantry.length} with a cost`}
        </button>
      ) : null}
    </Card>
  )
}

export function IngredientsSpendTab({ p }: { p: IngredientsPlain }) {
  const reduced = useReducedMotion()
  const href = useSurfaceHref()
  return (
    <>
      {p.flow.vendors.length > 0 ? (
        <Card caption="Invoices flowing into your food cost, last 30 days">
          <FlowMap flow={p.flow} moving={!reduced} />
        </Card>
      ) : null}
      <div className="ig-pair">
        <Card caption="By store, last 30 days">
          <BarRows rows={p.stores.map((s) => ({ key: s.key, title: s.title, value: s.value, fill: s.fill }))} />
        </Card>
        <Card caption="By vendor, last 30 days">
          <BarRows rows={p.vendors.slice(0, 8).map((s) => ({ key: s.key, title: s.title, value: s.value, fill: s.fill }))} />
          <Link className="ig-more" href={href("/dashboard/operations/vendors")}>
            Open Vendors
          </Link>
        </Card>
      </div>
    </>
  )
}

