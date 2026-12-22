"use client"

import { useState, type CSSProperties } from "react"
import { IntentLink as Link } from "@/components/counter/shell/intent-link"
import { MenuPhoto, useSurfaceHref } from "@/components/counter"
import { Answer, BigNumber, BigNumbers, Button, ButtonLink, Card, Freshness, Status, Statuses } from "@/components/counter/ui"
import type { AddOnRow, AddOns } from "@/lib/counter/add-ons"

/** Tiles before "Show all" (DESIGN.md "Page layout", rule 5): the first is drawn wide. */
const TILES_FIRST = 7

/**
 * The topping board (owner picked look C, 2026-12-06, mock
 * https://claude.ai/artifact/BPMVV2qSqeyYHHPd6PiC23): every add-on as a photo
 * tile with what one costs, how often it was rung and what that came to.
 * Shared by the desk and the phone. Every figure and word arrives from
 * `add-ons.ts`, the function Recipes' Toppings tab prints too.
 */
export function MenuAddOnsBoard({ a }: { a: AddOns }) {
  const href = useSurfaceHref()
  const [all, setAll] = useState(false)
  const costing = a.rows.filter((r) => r.uses > 0 && (r.kind === "adds" || r.kind === "hand" || r.kind === "missing"))
  const free = a.rows.filter((r) => r.uses > 0 && r.kind === "nothing")
  const off = a.rows.filter((r) => r.uses > 0 && r.kind === "removes")
  const shown = all ? costing : costing.slice(0, TILES_FIRST)
  return (
    <div className="cu-stack">
      <Card label="Add-ons in a sentence">
        <Answer>{a.sentence}</Answer>
        <Freshness />
        <BigNumbers>
          <BigNumber label={a.big.label} value={a.big.value} sub={a.big.sub} />
        </BigNumbers>
      </Card>
      {a.unpriced > 0 ? (
        <Statuses>
          <Status tone="bad">{`${a.unpriced} rung ${a.unpriced === 1 ? "add-on is" : "add-ons are"} missing a price`}</Status>
        </Statuses>
      ) : null}
      <div>
        <ButtonLink href={href("/dashboard/menu/add-ons")}>Add-ons without a cost</ButtonLink>
      </div>
      {costing.length > 0 ? (
        <Card caption={all || costing.length <= TILES_FIRST ? "Costs the most" : `Costs the most · ${TILES_FIRST} of ${costing.length}`}>
          <ul className="mn-board">
            {shown.map((r, i) => (
              <Tile key={r.key} r={r} i={i} wide={i === 0} href={href(r.href)} />
            ))}
          </ul>
          {costing.length > TILES_FIRST ? (
            <Button onClick={() => setAll((v) => !v)}>{all ? "Show fewer" : `Show all ${costing.length}`}</Button>
          ) : null}
        </Card>
      ) : null}
      {free.length > 0 || off.length > 0 ? (
        <Card caption="No cost of their own">
          <ul className="mn-plain">
            {off.map((r) => (
              <li key={r.key}>
                <Link href={href(r.href)}>{r.name}</Link>
                <span>{`${r.detail} · takes its part off the plate it was rung on`}</span>
              </li>
            ))}
            {free.map((r) => (
              <li key={r.key}>
                <Link href={href(r.href)}>{r.name}</Link>
                <span>{`${r.detail} · adds nothing, set by hand`}</span>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </div>
  )
}

function Tile({ r, i, wide, href }: { r: AddOnRow; i: number; wide: boolean; href: string }) {
  return (
    <li className={`mn-tile${wide ? " mn-tile--wide" : ""}`} style={{ "--i": i } as CSSProperties}>
      <Link href={href} className="mn-tile__a">
        <MenuPhoto frame={r.photo} alt="" size="full" />
        <span className="mn-tile__b">
          <span className="mn-tile__row">
            <span className="mn-tile__nm">{r.name}</span>
            {r.kind === "missing" ? <Status tone="bad">{r.each}</Status> : <span className="mn-tile__each">{r.each}</span>}
          </span>
          <span className="mn-tile__sub">{r.detail}</span>
          <span className="mn-tile__row">
            <span className="mn-tile__sub">Total</span>
            <span className="mn-tile__tot">{r.total}</span>
          </span>
          <span className="mn-tile__bar" aria-hidden="true">
            <i style={{ width: `${Math.round(r.share * 100)}%` }} />
          </span>
        </span>
      </Link>
    </li>
  )
}
