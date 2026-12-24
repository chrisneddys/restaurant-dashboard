"use client"

import { useSurfaceHref } from "@/components/counter"
import { Answer, BigNumber, BigNumbers, StoreCard, StoreCardGrid } from "@/components/counter/ui"
import type { FigureProps } from "@/components/counter"
import type { StoresHeadline, StoresTable } from "@/lib/counter/adapters/stores"

/**
 * The Stores page's two blocks, the same on the desk and the phone: what the
 * stores cost a month in one sentence, then one open column per store.
 */

/** A `Row` cell is a string, or `{ v, cls }` when it is marked. */
const text = (cell: unknown): string =>
  typeof cell === "object" && cell !== null && "v" in cell ? String((cell as { v: unknown }).v) : String(cell ?? "")

const sentenceCase = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

export function StoresAnswer({ data }: { data: StoresHeadline }) {
  const [locations, fixed, rates, missing] = data.cells as [FigureProps, FigureProps, FigureProps, FigureProps]
  const one = locations.value === "1"
  return (
    <div className="st-top">
      <Answer>
        {one ? "Your store costs" : `Your ${locations.value} stores cost`} <b>{fixed.value} a month</b> in rent, fixed pay, cleaning and
        linen. {sentenceCase(String(fixed.delta ?? ""))}.
      </Answer>
      <BigNumbers>
        <BigNumber label="Every month" value={String(fixed.value)} vs={{ change: "", tone: "flat", against: String(locations.delta ?? "") }} />
        <BigNumber
          label="App fees entered"
          value={String(rates.value)}
          vs={{ change: "", tone: "flat", against: String(rates.delta ?? "") }}
        />
        <BigNumber
          label="Numbers missing"
          value={String(missing.value)}
          vs={{ change: "", tone: "flat", against: missing.value === "0" ? "nothing to fill in" : String(missing.delta ?? "") }}
        />
      </BigNumbers>
    </div>
  )
}

export function StoreColumns({ data }: { data: StoresTable }) {
  const href = useSurfaceHref()
  return (
    <StoreCardGrid>
      {data.rows.map((r) => {
        // Same stores, same order: the phone row says which numbers are missing.
        const needs = data.phoneRows.find((p) => p.key === r.key)?.note ?? "complete"
        const stage = text(r.cells.status)
        const short = needs !== "complete"
        return (
          <StoreCard
            key={r.key}
            name={text(r.cells.store)}
            href={href(r.href ?? "/dashboard/stores")}
            status={{
              tone: short || stage !== "Open" ? "warn" : "good",
              label: short ? `${stage}, ${String(needs)}` : stage,
            }}
            figures={[
              { label: "Every month", value: sentenceCase(text(r.cells.fixed)) },
              { label: "Rent", value: sentenceCase(text(r.cells.rent)) },
              { label: "Food cost target", value: sentenceCase(text(r.cells.target)) },
            ]}
            note={text(r.cells.commissions)}
          />
        )
      })}
    </StoreCardGrid>
  )
}
