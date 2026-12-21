"use client"

import { useSurfaceHref } from "@/components/counter"
import { Answer, BigNumber, BigNumbers, StoreCard, StoreCardGrid } from "@/components/counter/ui"
import type { FigureProps } from "@/components/counter"
import type { StoresHeadline, StoresTable } from "@/lib/counter/adapters/stores"

/**
 * The Stores page's two blocks, the same on the desk and the phone: what the
 * stores cost a month in one sentence, then one open column per store.
 *
 * Every figure is the adapter's own string. This file only says them in
 * words: the adapter prints commissions as "UE 21.0% · DD 25.0% (default)",
 * which nobody outside the code reads as a delivery app's cut.
 */

/** A `Row` cell is a string, or `{ v, cls }` when it is marked. */
const text = (cell: unknown): string =>
  typeof cell === "object" && cell !== null && "v" in cell ? String((cell as { v: unknown }).v) : String(cell ?? "")

const sayRates = (cell: string): string =>
  cell === "not set"
    ? "App commissions not set"
    : cell
        .replace(/^UE /, "Uber takes ")
        .replace(" · DD ", ", DoorDash takes ")
        .replace(" (default)", ". Standard rates, not confirmed")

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
          label="App commissions entered"
          value={String(rates.value)}
          vs={{ change: "", tone: "flat", against: String(rates.delta ?? "").replace("platform defaults", "standard rates") }}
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
              tone: short || stage !== "Ready" ? "warn" : "good",
              label: short ? `${stage}, ${String(needs)}` : stage,
            }}
            figures={[
              { label: "Fixed cost a month", value: sentenceCase(text(r.cells.fixed)) },
              { label: "Rent", value: sentenceCase(text(r.cells.rent)) },
              { label: "Food cost target", value: sentenceCase(text(r.cells.target)) },
            ]}
            note={sayRates(text(r.cells.commissions))}
          />
        )
      })}
    </StoreCardGrid>
  )
}
