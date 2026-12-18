"use client"

import { useEffect, useState } from "react"
import { useCountUp } from "@/components/counter/motion/use-count-up"
import { useReducedMotion } from "@/components/counter/motion/use-reduced-motion"
import type { MonIcon } from "@/lib/counter/monitoring-words"
import type { CellState, DayLabel, Feed, MonForecasts, Tone } from "@/lib/counter/adapters/monitoring-plain"

/**
 * The pictures on the Monitoring page (mock
 * https://claude.ai/artifact/2ssAGD4xF8ron1V511nDuk): icons, the data map,
 * the health ring, heartbeat strips, day bars, a ring of where money went and
 * the forecast band. Inline SVG drawn from Counter tokens only; the shapes
 * lay themselves out from `counter-monitoring.css`, and every movement there
 * sits behind the motion tokens, so "reduce motion" stops it.
 *
 * The data map's flowing dots are this page's one loop. They only flow along
 * a feed that is working; a stopped feed turns red and stands still, which is
 * the point of drawing it.
 */

const PATHS: Record<MonIcon, string> = {
  cart: "M3 4h2l2.4 10.2a1 1 0 0 0 1 .8h8.2a1 1 0 0 0 1-.8L19 7H6M9 19a1.4 1.4 0 1 0 0 .01M17 19a1.4 1.4 0 1 0 0 .01",
  clock: "M12 3.5a8.5 8.5 0 1 0 0 17a8.5 8.5 0 1 0 0-17M12 7.5V12l3 2",
  mail: "M5.5 5.5h13a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2M4 7l8 6 8-6",
  plate: "M12 3.5a8.5 8.5 0 1 0 0 17a8.5 8.5 0 1 0 0-17M12 7.5a4.5 4.5 0 1 0 0 9a4.5 4.5 0 1 0 0-9",
  shield: "M12 3.5 5 6v5.5c0 4.3 3 7.6 7 9 4-1.4 7-4.7 7-9V6zM9 12l2.2 2.2L15.5 10",
  bell: "M6 16v-5a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20a2 2 0 0 0 4 0",
  chart: "M4 20V10M10 20V4M16 20v-7M21 20H3",
  crystal: "M4 18c3-1 5-5 8-10 3 5 5 9 8 10M3 21h18M12 4a2 2 0 1 0 0 4a2 2 0 1 0 0-4",
  people: "M9 6a3 3 0 1 0 0 6a3 3 0 1 0 0-6M3.5 19c.6-3 2.8-4.5 5.5-4.5s4.9 1.5 5.5 4.5M17 7.7a2.3 2.3 0 1 0 0 4.6a2.3 2.3 0 1 0 0-4.6M15.5 14.6c2.3-.3 4.4.9 5 3.6",
  store: "M4 9.5 5.5 4h13L20 9.5M4 9.5c0 1.4 1.1 2.5 2.7 2.5s2.6-1.1 2.6-2.5c0 1.4 1.1 2.5 2.7 2.5s2.7-1.1 2.7-2.5c0 1.4 1 2.5 2.6 2.5S20 10.9 20 9.5M5.5 12v8h13v-8",
  sync: "M4 12a8 8 0 0 1 13.7-5.6L20 9M20 4v5h-5M20 12a8 8 0 0 1-13.7 5.6L4 15M4 20v-5h5",
  page: "M6 3.5h8l4 4v13H6zM14 3.5v4h4",
  wave: "M3 12h4l2-5 4 10 2-5h6",
  coin: "M12 3.5a8.5 8.5 0 1 0 0 17a8.5 8.5 0 1 0 0-17M14.8 9.2c-.5-.9-1.6-1.5-2.8-1.5-1.6 0-2.8.9-2.8 2.1 0 2.8 5.8 1.5 5.8 4.4 0 1.2-1.3 2.1-3 2.1-1.3 0-2.4-.6-2.9-1.6M12 6v1.7M12 16.3V18",
}

export function MonIconMark({ name, size = 18 }: { name: MonIcon; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d={PATHS[name]} />
    </svg>
  )
}

/** Icon in a tinted square, toned by state. */
export function IconBox({ name, tone = "off" }: { name: MonIcon; tone?: Tone }) {
  return (
    <span className="mo-ib" data-tone={tone}>
      <MonIconMark name={name} />
    </span>
  )
}

/* ── health ring ──────────────────────────────────────────────────────── */

export function HealthRing({ working, total, tone }: { working: number; total: number; tone: Tone }) {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    const id = requestAnimationFrame(() => setShown(true))
    return () => cancelAnimationFrame(id)
  }, [])
  const shownN = useCountUp(working)
  const r = 44
  const c = 2 * Math.PI * r
  const share = total > 0 ? working / total : 0
  // Drawn at 55% on the server, then filled to the real share: the resting
  // frame is never an empty ring.
  const offset = c * (1 - (shown ? share : share * 0.55))
  return (
    <svg className="mo-ring" viewBox="0 0 108 108" role="img" aria-label={`${working} of ${total} jobs working`} data-tone={tone}>
      <circle className="mo-ring__track" cx="54" cy="54" r={r} />
      <circle
        className="mo-ring__value"
        cx="54"
        cy="54"
        r={r}
        strokeDasharray={c}
        strokeDashoffset={offset}
        transform="rotate(-90 54 54)"
      />
      <text className="mo-ring__n" x="54" y="52" textAnchor="middle" dominantBaseline="middle">
        {Math.round(shownN)}
      </text>
      <text className="mo-ring__of" x="54" y="72" textAnchor="middle">
        of {total} working
      </text>
    </svg>
  )
}

/* ── data map ─────────────────────────────────────────────────────────── */

const OUTPUTS = ["Overview", "P&L", "Labor", "Invoices"]

function Dot({ path, dur, begin, r }: { path: string; dur: number; begin: number; r: number }) {
  return (
    <circle className="mo-flow__dot" r={r}>
      <animateMotion dur={`${dur}s`} begin={`${begin}s`} repeatCount="indefinite" path={path} />
    </circle>
  )
}

/**
 * Where the data comes from: three sources, the dashboard, four pages. Two
 * drawings of one map (wide and tall); the stylesheet shows the one that fits
 * the block's own width.
 */
/**
 * The status under a source in the drawing: its last good run when it is
 * flowing ("3 hours ago"), otherwise its one-word state ("Not running"). The
 * box is a fixed width, so the full sentence ("has not run in 30 days",
 * "… · sign-in: 12 days left") stays in the "Is my data fresh?" cards below.
 */
function drawnStatus(f: Feed): string {
  return f.tone === "good" ? (f.line.split(" · ")[1] ?? f.word) : f.word
}

export function DataFlow({ feeds }: { feeds: Feed[] }) {
  const still = useReducedMotion()
  const src = feeds.slice(0, 3)
  const allOk = src.every((f) => f.tone === "good")
  const label =
    `Data flows from ${src.map((f) => f.line.split(" · ")[0]).join(", ")} into the dashboard, then to ` +
    `${OUTPUTS.join(", ")}. ${allOk ? "Every feed is flowing." : `Stopped: ${src.filter((f) => f.tone !== "good").map((f) => f.label).join(", ")}.`}`

  // Wide: sources left, hub centre, pages right.
  const hx = 340
  const hy = 115
  const wide = (
    <svg className="mo-flow__wide" viewBox="0 0 680 230" role="img" aria-label={label}>
      {src.map((f, i) => {
        const y = 35 + i * 80
        const d = `M186 ${y} C 260 ${y}, 260 ${hy}, ${hx - 62} ${hy}`
        const on = f.tone === "good"
        return (
          <g key={f.key} data-tone={f.tone}>
            <path className={on ? "mo-flow__pipe mo-flow__pipe--on" : "mo-flow__pipe mo-flow__pipe--off"} d={d} />
            {on && !still ? <Dot path={d} dur={2.2 + i * 0.35} begin={i * 0.4} r={4} /> : null}
            <rect className="mo-flow__box" x="6" y={y - 26} width="180" height="52" rx="8" />
            <g className="mo-flow__ic" transform={`translate(18 ${y - 9})`}>
              <MonIconMark name={f.icon} />
            </g>
            <text className="mo-flow__lbl" x="46" y={y - 3}>
              {f.line.split(" · ")[0]}
            </text>
            <text className="mo-flow__sub" x="46" y={y + 14}>
              {f.label} · {drawnStatus(f)}
            </text>
            <circle className="mo-flow__state" cx="170" cy={y - 12} r="4" />
          </g>
        )
      })}
      <rect className="mo-flow__hub" x={hx - 62} y={hy - 34} width="124" height="68" rx="10" />
      <text className="mo-flow__hubtxt" x={hx} y={hy - 4} textAnchor="middle">
        Your dashboard
      </text>
      <text className="mo-flow__sub" x={hx} y={hy + 14} textAnchor="middle">
        kept current by its jobs
      </text>
      {OUTPUTS.map((o, i) => {
        const y = 30 + i * 57
        const d = `M${hx + 62} ${hy} C 440 ${hy}, 440 ${y}, 520 ${y}`
        return (
          <g key={o}>
            <path className={allOk ? "mo-flow__pipe mo-flow__pipe--on" : "mo-flow__pipe"} d={d} />
            {allOk && !still ? <Dot path={d} dur={2.6} begin={1 + i * 0.3} r={3.5} /> : null}
            <rect className="mo-flow__box" x="520" y={y - 17} width="150" height="34" rx="6" />
            <text className="mo-flow__lbl" x="536" y={y + 5}>
              {o}
            </text>
          </g>
        )
      })}
    </svg>
  )

  // Tall: sources on top, hub, pages below.
  const tx = 170
  const ty = 150
  const tall = (
    <svg className="mo-flow__tall" viewBox="0 0 340 300" role="img" aria-label={label}>
      {src.map((f, i) => {
        const cx = 57 + i * 113
        const d = `M${cx} 70 C ${cx} 105, ${tx} 100, ${tx} ${ty - 26}`
        const on = f.tone === "good"
        return (
          <g key={f.key} data-tone={f.tone}>
            <path className={on ? "mo-flow__pipe mo-flow__pipe--on" : "mo-flow__pipe mo-flow__pipe--off"} d={d} />
            {on && !still ? <Dot path={d} dur={2 + i * 0.3} begin={i * 0.4} r={3.5} /> : null}
            <rect className="mo-flow__box" x={cx - 52} y="6" width="104" height="64" rx="8" />
            <g className="mo-flow__ic" transform={`translate(${cx - 9} 13)`}>
              <MonIconMark name={f.icon} />
            </g>
            <text className="mo-flow__lbl mo-flow__lbl--sm" x={cx} y="46" textAnchor="middle">
              {f.line.split(" · ")[0]}
            </text>
            <text className="mo-flow__sub mo-flow__sub--sm" x={cx} y="61" textAnchor="middle">
              {drawnStatus(f)}
            </text>
            <circle className="mo-flow__state" cx={cx + 42} cy="16" r="3.5" />
          </g>
        )
      })}
      <rect className="mo-flow__hub" x={tx - 70} y={ty - 26} width="140" height="52" rx="10" />
      <text className="mo-flow__hubtxt" x={tx} y={ty + 5} textAnchor="middle">
        Your dashboard
      </text>
      {OUTPUTS.map((o, i) => {
        const cx = 44 + i * 84
        const d = `M${tx} ${ty + 26} C ${tx} 210, ${cx} 205, ${cx} 250`
        return (
          <g key={o}>
            <path className={allOk ? "mo-flow__pipe mo-flow__pipe--on" : "mo-flow__pipe"} d={d} />
            {allOk && !still ? <Dot path={d} dur={2.4} begin={1 + i * 0.3} r={3} /> : null}
            <rect className="mo-flow__box" x={cx - 40} y="250" width="80" height="32" rx="6" />
            <text className="mo-flow__lbl mo-flow__lbl--sm" x={cx} y="271" textAnchor="middle">
              {o}
            </text>
          </g>
        )
      })}
    </svg>
  )

  return (
    <div className="mo-flow">
      {wide}
      {tall}
    </div>
  )
}

/* ── heartbeat ────────────────────────────────────────────────────────── */

const CELL_WORD: Record<CellState, string> = {
  ok: "worked",
  bad: "failed",
  mixed: "failed, then worked",
  none: "did not run",
}

export function Heartbeat({ cells, days }: { cells: CellState[]; days: DayLabel[] }) {
  return (
    <div className="mo-beat" role="img" aria-label={cells.map((c, i) => `${days[i]?.wd} ${days[i]?.d}: ${CELL_WORD[c]}`).join("; ")}>
      {cells.map((c, i) => (
        <span key={days[i]?.key ?? i} className="mo-beat__cell" data-state={c} style={{ animationDelay: `${i * 40}ms` }} />
      ))}
    </div>
  )
}

export function HeartbeatKey() {
  return (
    <div className="mo-key">
      <span><i data-state="ok" />Worked</span>
      <span><i data-state="bad" />Failed</span>
      <span><i data-state="mixed" />Failed, then fixed itself</span>
      <span><i data-state="none" />Did not run</span>
    </div>
  )
}

export function DayAxis({ days }: { days: DayLabel[] }) {
  return (
    <div className="mo-beat mo-beat--axis" aria-hidden="true">
      {days.map((d) => (
        <span key={d.key}>
          {d.wd.slice(0, 2)}
          <br />
          {d.d}
        </span>
      ))}
    </div>
  )
}

/* ── bars ─────────────────────────────────────────────────────────────── */

export function DayBars({
  values,
  labels,
  fmt,
  strong,
  faint,
  label,
}: {
  values: number[]
  labels: string[]
  fmt: (v: number) => string
  /** Indexes drawn in the warning colour. */
  strong?: number[]
  /** Indexes drawn faint (a week still running). */
  faint?: number[]
  label: string
}) {
  const W = 520
  const H = 150
  const pad = 20
  const bw = (W - pad * 2) / Math.max(1, values.length)
  const max = Math.max(...values, 0) || 1
  return (
    <svg className="mo-bars" viewBox={`0 0 ${W} ${H + 30}`} role="img" aria-label={label}>
      {[0, 0.5, 1].map((f) => (
        <line key={f} className="mo-grid" x1={pad} x2={W - pad} y1={H - f * (H - 18)} y2={H - f * (H - 18)} />
      ))}
      {values.map((v, i) => {
        const bh = (v / max) * (H - 18)
        const x = pad + i * bw + bw * 0.18
        const w = bw * 0.64
        const kind = strong?.includes(i) ? "strong" : faint?.includes(i) ? "faint" : "plain"
        return (
          <g key={`${labels[i]}:${i}`}>
            {v > 0 ? (
              <>
                <rect className="mo-bar" data-kind={kind} x={x} y={H - bh} width={w} height={bh} rx="3" style={{ animationDelay: `${i * 50}ms` }} />
                <text className="mo-bar__v" x={x + w / 2} y={H - bh - 6} textAnchor="middle">
                  {fmt(v)}
                </text>
              </>
            ) : (
              <text className="mo-bar__z" x={x + w / 2} y={H - 6} textAnchor="middle">
                {fmt(v)}
              </text>
            )}
            <text className="mo-bar__l" x={x + w / 2} y={H + 20} textAnchor="middle">
              {labels[i]}
            </text>
          </g>
        )
      })}
    </svg>
  )
}

/* ── where it went ────────────────────────────────────────────────────── */

export function Donut({ parts, total, label }: { parts: Array<{ key: string; usd: number }>; total: string; label: string }) {
  const r = 48
  const c = 2 * Math.PI * r
  const sum = parts.reduce((t, p) => t + p.usd, 0) || 1
  const lens = parts.map((p) => (p.usd / sum) * c)
  const starts = lens.map((_, i) => lens.slice(0, i).reduce((t, l) => t + l, 0))
  return (
    <svg className="mo-donut" viewBox="0 0 120 120" role="img" aria-label={label}>
      <circle className="mo-donut__track" cx="60" cy="60" r={r} />
      {parts.map((p, i) => (
        <circle
          key={p.key}
          className="mo-donut__part"
          data-i={i}
          cx="60"
          cy="60"
          r={r}
          strokeDasharray={`${lens[i]} ${c - lens[i]}`}
          strokeDashoffset={-starts[i]}
          transform="rotate(-90 60 60)"
        />
      ))}
      <text className="mo-donut__t" x="60" y="60" textAnchor="middle" dominantBaseline="middle">
        {total}
      </text>
    </svg>
  )
}

/* ── forecast band ────────────────────────────────────────────────────── */

function bandSvg(chart: NonNullable<MonForecasts["chart"]>, W: number, className: string) {
  const H = 220
  const L = 42
  const R = 12
  const T = 14
  const B = 30
  const vals = chart.points.flatMap((p) => [p.p10, p.p90, p.actual, p.pred]).filter((v): v is number => v !== null)
  const lo = Math.min(...vals)
  const hi = Math.max(...vals)
  const span = hi - lo || 1
  const min = Math.max(0, lo - span * 0.15)
  const max = hi + span * 0.15
  const n = chart.points.length
  const x = (i: number) => L + (i * (W - L - R)) / Math.max(1, n - 1)
  const y = (v: number) => T + (1 - (v - min) / (max - min)) * (H - T - B)
  const step = (max - min) / 3
  const ticks = [1, 2].map((k) => min + step * k)
  const fmtK = (v: number) => (v >= 1000 ? `$${(v / 1000).toFixed(1)}k` : `$${Math.round(v)}`)

  // Runs of consecutive points with a value, so a missing day is a gap.
  const runs = (pick: (p: (typeof chart.points)[number]) => boolean) => {
    const out: number[][] = []
    let cur: number[] = []
    chart.points.forEach((p, i) => {
      if (pick(p)) cur.push(i)
      else if (cur.length) {
        out.push(cur)
        cur = []
      }
    })
    if (cur.length) out.push(cur)
    return out
  }
  const band = runs((p) => p.p10 !== null && p.p90 !== null)
    .map((r) => {
      const top = r.map((i) => `${x(i)},${y(chart.points[i].p90 as number)}`).join("L")
      const bot = [...r].reverse().map((i) => `${x(i)},${y(chart.points[i].p10 as number)}`).join("L")
      return `M${top}L${bot}Z`
    })
    .join("")
  const line = (key: "pred" | "actual") =>
    runs((p) => p[key] !== null)
      .map((r) => `M${r.map((i) => `${x(i)},${y(chart.points[i][key] as number)}`).join("L")}`)
      .join("")
  const every = W < 400 ? 3 : 2

  return (
    <svg className={className} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${chart.store}: forecast range and what was sold, by day`}>
      {ticks.map((v) => (
        <g key={v}>
          <line className="mo-grid" x1={L} x2={W - R} y1={y(v)} y2={y(v)} />
          <text className="mo-axis" x={L - 6} y={y(v) + 4} textAnchor="end">
            {fmtK(v)}
          </text>
        </g>
      ))}
      <path className="mo-fc__band" d={band} />
      <path className="mo-fc__pred" d={line("pred")} />
      <path className="mo-fc__actual" d={line("actual")} pathLength={1} />
      {chart.points.map((p, i) =>
        p.actual !== null ? <circle key={p.key} className="mo-fc__dot" cx={x(i)} cy={y(p.actual)} r="3.2" /> : null,
      )}
      {chart.points.map((p, i) =>
        i % every === 0 || i === n - 1 ? (
          <text key={`l${p.key}`} className="mo-axis" x={x(i)} y={H - 8} textAnchor="middle">
            {i === 0 ? p.label : p.label.replace(/^[A-Za-z]+ /, "")}
          </text>
        ) : null,
      )}
    </svg>
  )
}

export function ForecastBand({ chart }: { chart: NonNullable<MonForecasts["chart"]> }) {
  return (
    <div className="mo-fc">
      {bandSvg(chart, 900, "mo-fc__wide")}
      {bandSvg(chart, 340, "mo-fc__tall")}
    </div>
  )
}
