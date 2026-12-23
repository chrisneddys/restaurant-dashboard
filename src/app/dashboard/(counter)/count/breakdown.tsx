"use client"

import type { CSSProperties } from "react"
import { SureTag } from "@/components/counter/ui"
import {
  enoughSay, flowBarSay, flowLines, flowParts, spreadSay, type FlowBox, type FlowLine, type FlowPart, type MissingRow,
} from "@/lib/counter/inventory-home"
import { unitDrawingFor } from "./unit-drawings"

/**
 * Where every pound of one item went between two inventories (owner-approved
 * mock-up, 2026-12-09): the lines in the order the sum is done, from what was
 * on the shelf to what is short; one ink bar of what was used, split the same
 * way with the short part dashed; and in plain words what the short would
 * have made and whether it is more than the size of the item alone can swing.
 *
 * Every line and bar piece carries its place in the sum (`data-i`, `--i`):
 * the bar piece takes its line's, and a Short answer wears the one wash
 * (`ih-wash`). In a sheet a tap opened, the CSS plays the sum from those, a
 * `--ct-dur-inv-flow` step a line; anywhere else it is drawn still.
 *
 * An item people cannot picture by its amount alone carries a drawing
 * (`UNIT_DRAWINGS`): the tomato's slicer under the lines, arriving with the
 * trim line it pictures; the sauce bag's bottles and cups above them.
 */
export function Breakdown({ row, from, to, unit, box = null }: { row: MissingRow; from: string; to: string; unit: string; box?: FlowBox }) {
  const lines = flowLines(row, from, to, box)
  const parts = flowParts(row)
  const enough = enoughSay(row)
  const spread = spreadSay(row)
  const unitCap = /^(each|ea|unit|units)$/i.test(unit.trim()) ? "" : ` · in ${unit}`
  // A bar piece arrives with the line it stands for.
  const lineOf = (k: FlowPart["key"]) => lines.findIndex((l) => (k === "logged" ? l.key === "thrown" : k === "short" ? l.key === "answer" : l.key === k))
  const drawing = unitDrawingFor(row)
  const trimAt = lines.findIndex((l) => l.key === "trim")
  const drawn = drawing?.draw(row, drawing.place === "top" ? 0 : trimAt >= 0 ? trimAt : lines.length) ?? null
  return (
    <div className="ih-flow">
      <div className="ih-headrow">
        <span className="ih-cap">{from} to {to}{unitCap}</span>
        {row.rough ? <SureTag sure="rough" /> : null}
      </div>
      {drawing?.place === "top" ? drawn : null}
      <dl className="ih-flow-lines">
        {lines.map((l, i) => <Line key={l.key} line={l} i={i} />)}
      </dl>
      {drawing?.place === "after" ? drawn : null}
      {parts ? (
        <div className="ih-flow-bar">
          <span className="ih-flow-bar__track" role="img" aria-label={flowBarSay(row, parts)}>
            {parts.map((p) => {
              const i = lineOf(p.key)
              return <i key={p.key} data-flow-part={p.key} data-i={i} style={{ width: `${p.share.toFixed(1)}%`, "--i": i } as CSSProperties} />
            })}
          </span>
          <span className="ih-flow-key" aria-hidden="true">
            {parts.map((p) => <span key={p.key} data-k={p.key}>{p.key === "short" ? "dashed = short" : p.key}</span>)}
          </span>
        </div>
      ) : null}
      {enough || spread || row.trimNote ? (
        <div className="ih-note">
          {enough || spread ? <p>{enough ? <b>{enough}</b> : null}{enough && spread ? " " : null}{spread}</p> : null}
          {row.trimNote ? <p className="ih-body">{row.trimNote}</p> : null}
        </div>
      ) : null}
    </div>
  )
}

function Line({ line, i }: { line: FlowLine; i: number }) {
  return (
    <div className={line.key === "answer" && line.label === "Short" ? "ih-flow-line ih-wash" : "ih-flow-line"} data-flow-line={line.key} data-i={i} data-total={line.total ? "" : undefined} style={{ "--i": i } as CSSProperties}>
      <dt>
        {line.sign ? `${line.sign} ` : ""}{line.label}
        {line.note ? <span className="ih-flow-line__note"> · {line.note}</span> : null}
      </dt>
      <dd>{line.value ?? ""}</dd>
    </div>
  )
}
