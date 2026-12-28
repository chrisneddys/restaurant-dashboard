"use client"

import { useState } from "react"
import { IntentLink as Link } from "@/components/counter/shell/intent-link"
import { useSurfaceHref } from "@/components/counter"
import {
  Answer,
  BigNumber,
  BigNumbers,
  Button,
  Card,
  Rows,
  Status,
  Statuses,
  type RowsColumn,
} from "@/components/counter/ui"
import type { RecipeToppings } from "@/lib/counter/adapters/recipes"

/** Rows shown before "Show all" (DESIGN.md "Page layout", rule 5). */
const ROWS_FIRST = 8

type Row = RecipeToppings["rows"][number]

/**
 * Toppings and add-ons, shared by the desk and the phone. Every figure and
 * word arrives from the recipes adapter's `toppings` section.
 */
export function RecipesToppingsView({ t }: { t: RecipeToppings }) {
  const href = useSurfaceHref()
  const [all, setAll] = useState(false)
  const columns: RowsColumn<Row>[] = [
    { key: "name", label: "Add-on", slot: "title", render: (r) => <Link className="ct-namelink" href={href(r.href)}>{r.name}</Link> },
    { key: "detail", label: "Sold", slot: "detail", render: (r) => r.detail },
    {
      key: "each",
      label: "Each",
      slot: "amount",
      align: "end",
      render: (r) => (r.tone === "bad" ? <Status tone="bad">{r.each}</Status> : r.each),
    },
    { key: "total", label: "In all", slot: "status", align: "end", render: (r) => r.total },
  ]
  const shown = all ? t.rows : t.rows.slice(0, ROWS_FIRST)
  return (
    <div className="cu-stack">
      <Card label="Add-ons in a sentence">
        <Answer>{t.sentence}</Answer>
        <BigNumbers>
          <BigNumber label={t.big.label} value={t.big.value} sub={t.big.sub} />
        </BigNumbers>
      </Card>
      {t.unpriced > 0 ? (
        <Statuses>
          <Status tone="bad">{`${t.unpriced} ${t.unpriced === 1 ? "add-on has" : "add-ons have"} no price`}</Status>
        </Statuses>
      ) : null}
      {t.rows.length > 0 ? (
        <Card caption={all || t.rows.length <= ROWS_FIRST ? "Costs most" : `Costs most · ${ROWS_FIRST} of ${t.rows.length}`}>
          <Rows columns={columns} rows={shown} rowKey={(r) => r.key} />
          {t.rows.length > ROWS_FIRST ? (
            <Button onClick={() => setAll((v) => !v)}>{all ? "Show fewer" : `Show all ${t.rows.length}`}</Button>
          ) : null}
        </Card>
      ) : null}
    </div>
  )
}
