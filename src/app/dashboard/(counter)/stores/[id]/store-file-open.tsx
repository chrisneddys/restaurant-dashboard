"use client"

import type { CSSProperties } from "react"
import { money } from "@/lib/counter/format"
import { Answer, BigNumber, BigNumbers, Status } from "@/components/counter/ui"
import type { StoreFileHead } from "@/lib/counter/adapters/stores"

/**
 * The drawn parts of a store file, shared by the desk file, the phone's
 * summary and the phone's editor. The two bars redraw from what is typed, so
 * a number shows its effect before it is saved.
 */

/** The file's answer: what the store costs a month, then its rates and what is missing. */
export function StoreFileTop({ data }: { data: StoreFileHead }) {
  const [fixed, target, commission, gaps] = data.cells
  const complete = gaps.value === "0"
  return (
    <div className="st-top">
      <Answer>
        {data.title} costs <b>{fixed.value} a month</b> in rent, fixed pay, cleaning and linen
        {data.otherCosts ? <>, plus <b>{data.otherCosts}</b> in other costs</> : null}.
        {complete ? " The file is complete." : ` Still missing: ${gaps.delta}.`}
      </Answer>
      <BigNumbers>
        <BigNumber label="Every month" value={fixed.value} vs={{ change: "", tone: "flat", against: fixed.delta ?? "" }} />
        <BigNumber
          label="Food cost target"
          value={target.value === "—" ? "Not set" : target.value}
          vs={{ change: "", tone: "flat", against: target.value === "—" ? "" : (target.delta ?? "") }}
        />
        <BigNumber
          label="Uber Eats delivery fee"
          value={commission.value === "—" ? "Not set" : commission.value}
          vs={{ change: "", tone: "flat", against: commission.delta ?? "" }}
        />
      </BigNumbers>
      <p className="st-facts">
        <Status tone={complete ? "good" : "warn"}>{complete ? "Nothing missing" : `${gaps.value} missing`}</Status>
        <span>{data.sub}</span>
      </p>
    </div>
  )
}

type CostPart = { key: string; label: string; value: number | null }

/** The monthly total as one bar, split in the order of the fields under it. */
export function CostBar({ parts }: { parts: CostPart[] }) {
  const real = parts.filter((p): p is CostPart & { value: number } => p.value !== null && p.value > 0)
  const total = real.reduce((t, p) => t + p.value, 0)
  if (total === 0) return null
  return (
    <figure className="st-cost">
      <figcaption>
        <b>{money(total)}</b> a month with everything below
      </figcaption>
      <div className="st-cost__bar" aria-hidden>
        {real.map((p) => (
          <i key={p.key} data-part={p.key} style={{ flexGrow: p.value }} />
        ))}
      </div>
      <ul>
        {real.map((p) => (
          <li key={p.key} data-part={p.key}>
            {p.label} <b>{money(p.value)}</b>
          </li>
        ))}
      </ul>
    </figure>
  )
}

const ORDER = 20
const cents = (n: number) => money(n, { cents: true })
const usable = (pct: number | null): pct is number => pct !== null && pct >= 0 && pct <= 100

/** What is left of a $20 order after the app's cut. A blank rate draws nothing: it is not known, not free. */
export function KeepBar({ pct }: { pct: number | null }) {
  if (!usable(pct)) return <span className="st-keep st-keep--none">Fee not known</span>
  const keep = 1 - pct / 100
  return (
    <span className="st-keep">
      <span className="st-keep__bar" aria-hidden>
        <i style={{ "--keep": keep } as CSSProperties} />
      </span>
      <span>
        You keep <b>{cents(ORDER * keep)}</b> of a $20 order
      </span>
    </span>
  )
}

/** One sentence: which app takes the most of a $20 order at the rates typed below. */
export function worstRate(rates: { label: string; pct: number | null }[]): string {
  const known = rates.filter((r): r is { label: string; pct: number } => usable(r.pct))
  const top = Math.max(...known.map((r) => r.pct))
  if (known.length === 0 || top === 0) return "No app fee is filled in yet."
  const worst = known.filter((r) => r.pct === top).map((r) => r.label)
  const names = worst.length === 1 ? worst[0] : `${worst.slice(0, -1).join(", ")} and ${worst.at(-1)}`
  return `On a $20 order, ${names} ${worst.length === 1 ? "takes" : "take"} the most: ${cents((ORDER * top) / 100)}${worst.length === 1 ? "" : " each"}.`
}
