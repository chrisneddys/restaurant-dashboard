"use client"

import type { CSSProperties } from "react"
import { layoutFlow } from "@/lib/counter/usage-flow"
import type { UsageDay, UsageDays, UsageHour, UsageSummary } from "@/lib/counter/adapters/monitoring-usage"

/**
 * The Usage page's drawings: the flow of sources into resources, the same
 * split as stacked bars (the phone's form, and a narrow desk's), today hour by
 * hour, and the month as a calendar. Every word and figure comes from the
 * adapter; these only draw. Colours are the `--ct-src-*` tokens, set per
 * source by a `us-c--<source>` class (`src/styles/counter-usage.css`).
 */

export const SOURCE_LABEL: Record<string, string> = {
  tv: "TV screens",
  dashboard: "Dashboard",
  phone: "Phone app",
  crew: "Crew checks",
  sync: "Scheduled syncs",
  ask: "Ask",
}

export function Swatch({ source }: { source: string }) {
  return <i className={`us-sw us-c--${source}`} aria-hidden="true" />
}

export function SourceKey({ sources }: { sources: { key: string; name: string }[] }) {
  return (
    <span className="us-key">
      {sources.map((s) => (
        <span key={s.key}>
          <Swatch source={s.key} />
          {s.name}
        </span>
      ))}
    </span>
  )
}

/** Six chips: "All sources" and one per source. A picked chip lights its bands and dims the rest. */
export function SourceChips({
  sources,
  picked,
  onPick,
}: {
  sources: { key: string; name: string }[]
  picked: string | null
  onPick: (key: string | null) => void
}) {
  return (
    <div className="us-chips" role="group" aria-label="Follow one source">
      <button type="button" className="us-chip" aria-pressed={picked === null} onClick={() => onPick(null)}>
        <i className="us-sw us-sw--all" aria-hidden="true" />
        All sources
      </button>
      {sources.map((s) => (
        <button key={s.key} type="button" className="us-chip" aria-pressed={picked === s.key} onClick={() => onPick(picked === s.key ? null : s.key)}>
          <Swatch source={s.key} />
          {s.name}
        </button>
      ))}
    </div>
  )
}

type Resource = UsageSummary["resources"][number]
const shareOf = (r: Resource, source: string) => r.rows.find((x) => x.key === source)?.fill ?? 0

/**
 * Sources on the left, the four resources on the right, each band as thick
 * as that source's share. `moving` draws the dashes along each band; the page
 * passes it only with reduced motion off and the live view not paused, and
 * the CSS runs them only under `prefers-reduced-motion: no-preference` too.
 */
export function FlowDrawing({ summary, picked, moving }: { summary: UsageSummary; picked: string | null; moving: boolean }) {
  const f = layoutFlow({
    sources: summary.sources.map((s) => ({ key: s.key, label: s.name, sub: s.calls })),
    resources: summary.resources.map((r) => ({
      key: r.key,
      label: r.title,
      sub: r.total,
      shares: Object.fromEntries(summary.sources.map((s) => [s.key, shareOf(r, s.key)])),
    })),
  })
  return (
    <svg
      className="us-flow__svg"
      viewBox={`0 0 ${f.w} ${f.h}`}
      role="img"
      aria-label="Today's load, from six sources into Vercel CPU, database requests, Redis commands and server calls. The same split follows as text."
      data-picked={picked ?? undefined}
    >
      {f.bands.map((b, i) => (
        <path
          key={`${b.source}-${b.resource}`}
          className={`us-band us-c--${b.source}`}
          data-on={picked === null || picked === b.source ? "true" : "false"}
          d={b.d}
          style={{ "--i": i } as CSSProperties}
        />
      ))}
      {moving
        ? f.bands
            .filter((b) => b.thickness >= 3)
            .map((b) => (
              <path
                key={`dash-${b.source}-${b.resource}`}
                className="us-dash"
                data-on={picked === null || picked === b.source ? "true" : "false"}
                d={b.mid}
              />
            ))
        : null}
      <g className="us-flow__nodes">
        {f.sources.map((s) => (
          <rect key={s.key} x={162} y={s.y} width={8} height={s.h} rx={2} />
        ))}
        {f.resources.map((r) => (
          <rect key={r.key} x={590} y={r.y} width={8} height={r.h} rx={2} />
        ))}
      </g>
      {f.sources.map((s) => (
        <g key={`l-${s.key}`} className="us-flow__label" data-on={picked === null || picked === s.key ? "true" : "false"}>
          <text x={152} y={s.labelY} textAnchor="end" className="us-flow__name">
            {s.label}
          </text>
          <text x={152} y={s.labelY + 14} textAnchor="end" className="us-flow__sub">
            {s.sub}
          </text>
        </g>
      ))}
      {f.resources.map((r) => (
        <g key={`r-${r.key}`} className="us-flow__label">
          <text x={608} y={r.labelY - 2} className="us-flow__name">
            {r.label}
          </text>
          <text x={608} y={r.labelY + 13} className="us-flow__sub">
            {r.sub}
          </text>
        </g>
      ))}
    </svg>
  )
}

/** The same split as one stacked bar per resource: the phone's form of the flow. */
export function StackedShares({ summary, picked }: { summary: UsageSummary; picked: string | null }) {
  return (
    <ul className="us-stacks" data-picked={picked ?? undefined}>
      {summary.resources.map((r) => (
        <li key={r.key}>
          <span className="us-stacks__top">
            <b>{r.estimated ? `${r.title} (estimated split)` : r.title}</b>
            <span>{r.total}</span>
          </span>
          {r.rows.length > 0 ? (
            <span className="us-stacks__bar" role="img" aria-label={`${r.title}: ${r.rows.map((x) => `${x.title} ${x.value}`).join(", ")}`}>
              {summary.sources.map((s) => {
                const share = shareOf(r, s.key)
                return share > 0 ? (
                  <i
                    key={s.key}
                    className={`us-c--${s.key}`}
                    data-on={picked === null || picked === s.key ? "true" : "false"}
                    style={{ flexGrow: share }}
                  />
                ) : null
              })}
              {/* What is not one of the six (sign-in and other pages) stays as track. */}
              <i className="us-stacks__rest" style={{ flexGrow: Math.max(0, 1 - summary.sources.reduce((n, s) => n + shareOf(r, s.key), 0)) }} />
            </span>
          ) : (
            <span className="us-stacks__none">Nothing counted yet today</span>
          )}
        </li>
      ))}
    </ul>
  )
}

/** Today's 24 hours, each a stack of the six sources; hours not yet reached are faint. */
export function HourBars({ hours }: { hours: UsageHour[] }) {
  const max = Math.max(1, ...hours.map((h) => h.total))
  return (
    <div className="us-hours">
      <div className="us-hours__bars">
        {hours.map((h, i) => (
          <span
            key={h.key}
            className="us-hours__col"
            role="img"
            aria-label={h.ariaLabel}
            data-ahead={h.reached ? undefined : "true"}
            data-now={h.partial ? "true" : undefined}
            style={{ "--i": i } as CSSProperties}
          >
            {h.segs
              .filter((x) => x.value > 0)
              .map((x) => (
                <i key={x.source} className={`us-c--${x.source}`} style={{ height: `${(x.value / max) * 100}%` }} />
              ))}
          </span>
        ))}
      </div>
      <div className="us-hours__axis" aria-hidden="true">
        {hours.map((h) => (
          <span key={h.key}>{h.label}</span>
        ))}
      </div>
    </div>
  )
}

/** The month as a calendar, Sunday first. A day is a button; picking one opens its split by source. */
export function MonthGrid({ days, picked, onPick }: { days: UsageDays; picked: string | null; onPick: (key: string) => void }) {
  return (
    <div className="us-month">
      <div className="us-month__head" aria-hidden="true">
        {days.weekdays.map((w) => (
          <span key={w}>{w}</span>
        ))}
      </div>
      <div className="us-month__grid" role="group" aria-label={days.title}>
        {Array.from({ length: days.lead }, (_, i) => (
          <span key={`lead-${i}`} aria-hidden="true" />
        ))}
        {days.days.map((d) => (
          <DayButton key={d.key} d={d} picked={picked === d.key} onPick={onPick} />
        ))}
      </div>
      <span className="us-month__key">
        <span>Quiet</span>
        {[1, 2, 3, 4].map((l) => (
          <i key={l} className="us-day__sw" data-level={l} aria-hidden="true" />
        ))}
        <span>Busy</span>
        <i className="us-day__sw" data-state="none" aria-hidden="true" />
        <span>No count</span>
      </span>
    </div>
  )
}

function DayButton({ d, picked, onPick }: { d: UsageDay; picked: boolean; onPick: (key: string) => void }) {
  return (
    <button
      type="button"
      className="us-day"
      data-level={d.level}
      data-state={d.state}
      data-today={d.partial ? "true" : undefined}
      aria-pressed={picked}
      aria-label={d.ariaLabel}
      disabled={d.state === "future"}
      onClick={() => onPick(d.key)}
    >
      {d.n}
    </button>
  )
}

/** Rows of one colour per source: a day's split. */
export function SourceRows({ rows }: { rows: { key: string; source: string; title: string; value: string; fill: number; sub?: string }[] }) {
  const max = Math.max(0.0001, ...rows.map((r) => r.fill))
  return (
    <ul className="us-rows">
      {rows.map((r) => (
        <li key={r.key}>
          <span className="us-rows__name">{r.title}</span>
          <span className="us-rows__trk">
            <i className={`us-c--${r.source}`} style={{ transform: `scaleX(${r.fill / max})` }} />
          </span>
          <span className="us-rows__v">
            {r.value}
            {r.sub ? <small>{r.sub}</small> : null}
          </span>
        </li>
      ))}
    </ul>
  )
}
