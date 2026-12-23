"use client"

import type { CSSProperties } from "react"
import type { IngredientsPlain, PlainSlice } from "@/lib/counter/ingredients-plain"

/**
 * The Ingredients page's drawings: the costed ring, a price line (small on a
 * card, large on Prices), the spend ring and the invoice-to-plate map. Every
 * word and figure comes from `ingredients-plain.ts`; these only draw.
 *
 * Colours are Counter tokens through `counter-ingredients.css`. Motion is
 * CSS only (a ring that fills, a line that draws, dots along the map), on
 * transform, opacity and stroke offsets, timed by the `--ct-dur-*` tokens, so
 * the one reduced-motion rule zeroes all of it; the map's dots also run only
 * under `prefers-reduced-motion: no-preference`.
 */

/** "67 of 89 costed": the share of the catalogue that has a cost. */
export function CostRing({ costed, total, size = 112 }: { costed: number; total: number; size?: number }) {
  const r = size / 2 - 7
  const c = 2 * Math.PI * r
  const share = total > 0 ? costed / total : 0
  const tone = share >= 0.95 ? "good" : share >= 0.6 ? "warn" : "bad"
  return (
    <svg
      className={`ig-ring ig-ring--${tone}`}
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      role="img"
      aria-label={`${costed} of ${total} ingredients have a cost`}
    >
      <circle className="ig-ring__trk" cx={size / 2} cy={size / 2} r={r} />
      <circle
        className="ig-ring__v"
        cx={size / 2}
        cy={size / 2}
        r={r}
        transform={`rotate(-90 ${size / 2} ${size / 2})`}
        style={{ strokeDasharray: c, "--ig-c": c, "--ig-to": c * (1 - share) } as CSSProperties}
      />
      <text className="ig-ring__n" x="50%" y="46%" fontSize={size / 4.3}>
        {costed}
      </text>
      <text className="ig-ring__sub" x="50%" y="67%" fontSize={size / 10.5}>
        {`of ${total}`}
        <tspan className="ig-ring__unit"> costed</tspan>
      </text>
    </svg>
  )
}

function bounds(series: number[]) {
  const lo = Math.min(...series)
  const hi = Math.max(...series)
  return { lo, hi, rg: hi - lo || Math.max(hi * 0.1, 0.01) }
}

/** A small line of 12 weekly prices: red when the price is up, green when down. */
export function PriceSpark({ series, up, width = 140, height = 32 }: { series: number[]; up: boolean; width?: number; height?: number }) {
  if (series.length < 2) return null
  const pad = 4
  const { lo, rg } = bounds(series)
  const pts = series.map((v, i) => [pad + (i * (width - 2 * pad)) / (series.length - 1), height - pad - ((v - lo) / rg) * (height - 2 * pad)])
  const d = pts.map((p, i) => `${i ? "L" : "M"}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(" ")
  const end = pts[pts.length - 1]
  return (
    <svg className={`ig-spark ${up ? "is-up" : "is-down"}`} viewBox={`0 0 ${width} ${height}`} aria-hidden="true" focusable="false">
      <path className="ig-spark__area" d={`${d} L${end[0]} ${height} L${pad} ${height}Z`} />
      <path className="ig-spark__line" d={d} pathLength={1} />
      <circle className="ig-spark__end" cx={end[0]} cy={end[1]} r={3} />
    </svg>
  )
}

/**
 * The large price line on Prices: one step per week, the usual price as a
 * dashed line, the first and last week labelled. `money` formats an axis value.
 */
export function PriceLine({
  series,
  usual,
  up,
  labels,
  money,
  label,
}: {
  series: number[]
  usual: number
  up: boolean
  labels: string[]
  money: (v: number) => string
  label: string
}) {
  if (series.length < 2) return null
  const W = 620
  const H = 210
  const L = 56
  const R = 12
  const T = 12
  const B = 26
  const all = [...series, usual]
  const lo = Math.min(...all) * 0.94
  const hi = Math.max(...all) * 1.04
  const X = (i: number) => L + (i * (W - L - R)) / (series.length - 1)
  const Y = (v: number) => T + ((hi - v) / (hi - lo || 1)) * (H - T - B)
  let d = `M${X(0)} ${Y(series[0]).toFixed(1)}`
  series.forEach((v, i) => {
    if (i > 0) d += ` H${X(i).toFixed(1)} V${Y(v).toFixed(1)}`
  })
  const ticks = [lo, (lo + hi) / 2, hi]
  const last = series.length - 1
  const mid = Math.floor(last / 2)
  return (
    <svg className={`ig-line ${up ? "is-up" : "is-down"}`} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
      {ticks.map((t) => (
        <g key={t}>
          <line className="ig-line__grid" x1={L} x2={W - R} y1={Y(t)} y2={Y(t)} />
          <text className="ig-line__axis" x={L - 6} y={Y(t) + 4} textAnchor="end">
            {money(t)}
          </text>
        </g>
      ))}
      {[0, mid, last].map((i) => (
        <text key={i} className="ig-line__axis" x={X(i)} y={H - 6} textAnchor={i === 0 ? "start" : i === last ? "end" : "middle"}>
          {labels[i]}
        </text>
      ))}
      <line className="ig-line__usual" x1={L} x2={W - R} y1={Y(usual)} y2={Y(usual)} />
      <text className="ig-line__axis ig-line__usual-lbl" x={W - R} y={Y(usual) - 6} textAnchor="end">
        usual price
      </text>
      <path className="ig-line__area" d={`${d} V${H - B} H${L}Z`} />
      <path className="ig-line__path" d={d} pathLength={1} />
      <circle className="ig-line__end" cx={X(last)} cy={Y(series[last])} r={4.5} />
    </svg>
  )
}

/** Where the 30 days' money went, as a ring of groups with a key beside it. */
export function SpendRing({ mix, total, size = 128 }: { mix: PlainSlice[]; total: string; size?: number }) {
  const r = size / 2 - 11
  const c = 2 * Math.PI * r
  // Where each arc starts: the shares before it, worked out before drawing.
  const starts = mix.map((_, i) => mix.slice(0, i).reduce((t, m) => t + m.share * c, 0))
  const top = mix[0]
  return (
    <div className="ig-mix">
      <svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        role="img"
        aria-label={`Where ${total} went: ${mix.map((m) => `${m.name} ${Math.round(m.share * 100)}%`).join(", ")}`}
      >
        {mix.map((m, i) => {
          const len = m.share * c
          return (
            <circle
              key={m.key}
              className={`ig-mix__arc ig-t--${m.tone}`}
              cx={size / 2}
              cy={size / 2}
              r={r}
              transform={`rotate(-90 ${size / 2} ${size / 2})`}
              style={{ strokeDasharray: `${Math.max(len - 2, 0)} ${c}`, strokeDashoffset: -starts[i], "--i": i } as CSSProperties}
            />
          )
        })}
        {top ? (
          <>
            <text className="ig-ring__n" x="50%" y="47%" fontSize={size / 7}>
              {`${Math.round(top.share * 100)}%`}
            </text>
            <text className="ig-ring__sub" x="50%" y="63%" fontSize={size / 12.5}>
              {top.name.toLowerCase()}
            </text>
          </>
        ) : null}
      </svg>
      <ul className="ig-mix__key">
        {mix.map((m) => (
          <li key={m.key}>
            <i className={`ig-t--${m.tone}`} aria-hidden="true" />
            <span>{m.name}</span>
            <b>{m.value}</b>
          </li>
        ))}
      </ul>
    </div>
  )
}

/**
 * Invoices from the biggest vendors, into the catalogue, into recipes, into
 * food cost. Wide form on a desk; the CSS swaps in the tall form below 560px
 * of the block's own width.
 */
export function FlowMap({ flow, moving }: { flow: IngredientsPlain["flow"]; moving: boolean }) {
  const v = flow.vendors.slice(0, 4)
  const wide = (
    <svg className="ig-flow__wide" viewBox="0 0 640 200" role="img" aria-label={ariaOf(flow)}>
      {v.map((x, i) => {
        const y = 28 + i * 48
        return (
          <g key={x.name}>
            <path id={`ig-fw${i}`} className="ig-flow__pipe" d={`M150 ${y} C 210 ${y}, 210 100, 262 100`} />
            {moving ? <Dot path={`ig-fw${i}`} dur={2 + i * 0.3} begin={i * 0.35} /> : null}
            <rect className="ig-flow__box" x="4" y={y - 18} width="146" height="36" rx="6" />
            <text className="ig-flow__lbl" x="16" y={y + 4}>
              {cut(x.name, 13)}
            </text>
            <text className="ig-flow__sub" x="140" y={y + 4} textAnchor="end">
              {x.value}
            </text>
          </g>
        )
      })}
      <path id="ig-fw-a" className="ig-flow__pipe" d="M386 100 H440" />
      <path id="ig-fw-b" className="ig-flow__pipe" d="M530 100 H546" />
      {moving ? (
        <>
          <Dot path="ig-fw-a" dur={1.4} begin={0} />
          <Dot path="ig-fw-b" dur={1} begin={0.5} />
        </>
      ) : null}
      <rect className="ig-flow__hub" x="262" y="66" width="124" height="68" rx="10" />
      <text className="ig-flow__lbl" x="324" y="96" textAnchor="middle">{`${flow.total} ingredients`}</text>
      <text className="ig-flow__sub" x="324" y="114" textAnchor="middle">{`${flow.costed} have a cost`}</text>
      <rect className="ig-flow__box" x="440" y="74" width="90" height="52" rx="8" />
      <text className="ig-flow__lbl" x="485" y="97" textAnchor="middle">{`${flow.recipes} recipes`}</text>
      <text className="ig-flow__sub" x="485" y="114" textAnchor="middle">plate cost</text>
      <rect className="ig-flow__box" x="546" y="74" width="90" height="52" rx="8" />
      <text className="ig-flow__lbl" x="591" y="97" textAnchor="middle">Food cost</text>
      <text className="ig-flow__sub" x="591" y="114" textAnchor="middle">on the P&amp;L</text>
    </svg>
  )
  const step = v.length > 0 ? 320 / v.length : 80
  const tall = (
    <svg className="ig-flow__tall" viewBox="0 0 320 250" role="img" aria-label={ariaOf(flow)}>
      {v.map((x, i) => {
        const cx = step / 2 + i * step
        return (
          <g key={x.name}>
            <path id={`ig-ft${i}`} className="ig-flow__pipe" d={`M${cx} 52 C ${cx} 80, 160 72, 160 96`} />
            {moving ? <Dot path={`ig-ft${i}`} dur={1.8 + i * 0.3} begin={i * 0.35} /> : null}
            <rect className="ig-flow__box" x={cx - step / 2 + 3} y="6" width={step - 6} height="46" rx="6" />
            <text className="ig-flow__lbl ig-flow__lbl--sm" x={cx} y="26" textAnchor="middle">
              {cut(x.name.split(" ")[0], 10)}
            </text>
            <text className="ig-flow__sub ig-flow__lbl--sm" x={cx} y="42" textAnchor="middle">
              {x.value}
            </text>
          </g>
        )
      })}
      <rect className="ig-flow__hub" x="98" y="96" width="124" height="52" rx="10" />
      <text className="ig-flow__lbl" x="160" y="118" textAnchor="middle">{`${flow.total} ingredients`}</text>
      <text className="ig-flow__sub" x="160" y="136" textAnchor="middle">{`${flow.costed} have a cost`}</text>
      <path id="ig-ft-a" className="ig-flow__pipe" d="M160 148 V170" />
      <path className="ig-flow__pipe" d="M160 170 H90 V188 M160 170 H230 V188" />
      {moving ? <Dot path="ig-ft-a" dur={1.2} begin={0} /> : null}
      <rect className="ig-flow__box" x="40" y="188" width="100" height="50" rx="8" />
      <text className="ig-flow__lbl" x="90" y="210" textAnchor="middle">{`${flow.recipes} recipes`}</text>
      <text className="ig-flow__sub" x="90" y="227" textAnchor="middle">plate cost</text>
      <rect className="ig-flow__box" x="180" y="188" width="100" height="50" rx="8" />
      <text className="ig-flow__lbl" x="230" y="210" textAnchor="middle">Food cost</text>
      <text className="ig-flow__sub" x="230" y="227" textAnchor="middle">on the P&amp;L</text>
    </svg>
  )
  return (
    <div className="ig-flow">
      {wide}
      {tall}
    </div>
  )
}

function Dot({ path, dur, begin }: { path: string; dur: number; begin: number }) {
  return (
    <circle className="ig-flow__dot" r={3.5}>
      <animateMotion dur={`${dur}s`} begin={`${begin}s`} repeatCount="indefinite">
        <mpath href={`#${path}`} />
      </animateMotion>
    </circle>
  )
}

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

const ariaOf = (flow: IngredientsPlain["flow"]) =>
  `Invoices from ${flow.vendors.map((x) => x.name).join(", ")} flow into ${flow.total} ingredients, ` +
  `then ${flow.recipes} recipes, then food cost on the P and L.`
