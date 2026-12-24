import type { CSSProperties, ReactNode } from "react"
import type { MissingRow } from "@/lib/counter/inventory-home"
import type { PackBreakdown } from "@/lib/counter/pack-breakdown"

/**
 * Drawings for a unit people cannot picture (DESIGN.md "Pictures and motion
 * that explain" 4; owner-approved mock-ups, 2026-12-09): "23% trim" means
 * little until it is one tomato through the slicer with its two ends dropping
 * away, and "64 oz" little until it is a bag that fills 1.7 bottles or 42
 * cups. Inline SVG in ink and accent tokens, labelled for screen readers.
 *
 * The item breakdown looks an item up here by its invoice name
 * (`UNIT_DRAWINGS`); an item with no entry draws nothing. Drawn still, the
 * picture is the answer: slices apart, ends dropped. In a sheet a tap opened
 * (`.ih-sheet[data-fresh]`) the CSS plays it, from `--at`, the place in the
 * sum the drawing stands for: the slices part, then the ends drop; the bag's
 * equivalents rise one after another.
 */

type Drawable = Pick<MissingRow, "rawName" | "trimNote">

type UnitDrawingEntry = {
  kind: "slicer" | "bag"
  /** The invoice name it is for. */
  match: RegExp
  /** Above the breakdown's lines (an equivalence to read first) or under them (a picture of one line). */
  place: "top" | "after"
  /** Null when the item lacks the figures to draw it: none are made up. */
  draw: (row: Drawable, at: number) => ReactNode
}

// ---------------------------------------------------------------- tomato

/**
 * One tomato's figures from the trim measured for it (the slicer test's note,
 * "77% usable, 17.7 g a slice, 8.7 slices a tomato"): slices a tomato, and the
 * share cut off. Null when the note does not say both.
 */
export function slicerFigures(note: string | null): { slices: number; trimPct: number } | null {
  if (!note) return null
  const usable = /(\d+(?:\.\d+)?)\s*%\s*usable/i.exec(note)
  const slices = /(\d+(?:\.\d+)?)\s*slices a tomato/i.exec(note)
  if (!usable || !slices) return null
  return { slices: Number(slices[1]), trimPct: Math.round(100 - Number(usable[1])) }
}

/** 8.7 → [8, 9]; a whole number is itself. */
const around = (n: number): [number, number] => [Math.floor(n), Math.ceil(n)]

// The mock-up's slicer, in a 248 × 60 box: an end, eight slices, an end.
const PIECES = Array.from({ length: 10 }, (_, i) => {
  const end = i === 0 || i === 9
  const x = i === 0 ? 4 : i === 9 ? 226 : 18 + (i - 1) * 26
  // Closed up, the tomato is whole: each piece sits nearer the middle by this much.
  return { end, x, w: end ? 10 : 22, dx: (4.5 - i) * 3 }
})

function SlicerDrawing({ slices, trimPct, at = 0 }: { slices: number; trimPct: number; at?: number }) {
  const [lo, hi] = around(slices)
  const range = lo === hi ? `${lo}` : `${lo}–${hi}`
  const rangeSaid = lo === hi ? `${lo}` : `${lo} to ${hi}`
  return (
    <figure className="ih-draw" data-drawing="slicer" style={{ "--at": at } as CSSProperties}>
      <svg
        className="ih-draw__svg ih-slicer"
        role="img"
        aria-label={`One tomato through the slicer: ${rangeSaid} slices go on burgers, the 2 ends go in the trash`}
        width="248" height="60" viewBox="0 0 248 60"
      >
        {PIECES.map((p, i) => (
          <g key={i} className="ih-slicer__piece" data-piece={p.end ? "end" : "slice"} style={{ "--dx": `${p.dx}px` } as CSSProperties}>
            {p.end ? (
              <g className="ih-slicer__end"><rect className="ih-slicer__rind" x={p.x} y="6" width={p.w} height="40" rx="5" /></g>
            ) : (
              <rect className="ih-slicer__flesh" x={p.x} y="6" width={p.w} height="40" rx="3" />
            )}
          </g>
        ))}
      </svg>
      <figcaption className="ih-draw__say">
        <b>One tomato:</b> {range} slices for burgers, <span className="ih-draw__quiet">2 ends to the trash ({trimPct}%)</span>
      </figcaption>
    </figure>
  )
}

// ---------------------------------------------------------------- house sauce

/**
 * The owner's figures (2026-12-09): the sauce comes in a 4 lb (64 oz) bag; a
 * full squeeze bottle weighs about 1,142 g and an empty one 68 g, so it holds
 * about 1,074 g (37.9 oz, the "Sauce bottles" box on the inventory list); a
 * side-of-sauce cup filled from a bag is 1.52 oz. Said as what one bag comes
 * to, not as what a side of sauce uses: the stores are moving from pre-filled
 * cups to filling their own.
 */
const BAG_LB = 4
const BOTTLE_G = 1074
const CUP_OZ = 1.52
const G_PER_OZ = 28.349523125

/** One bag in bottles (to a tenth) and in cups (whole). */
export function bagFigures() {
  const bagOz = BAG_LB * 16
  return {
    bagLb: BAG_LB,
    bottles: Math.round((bagOz / (BOTTLE_G / G_PER_OZ)) * 10) / 10,
    cups: Math.round(bagOz / CUP_OZ),
    bottleG: BOTTLE_G,
    cupOz: CUP_OZ,
  }
}

function BagDrawing({ at = 0 }: { at?: number }) {
  const f = bagFigures()
  const cells: Array<{ icon: ReactNode; what: string; each: string }> = [
    {
      what: "1 bag", each: `${f.bagLb} lb`,
      icon: <><path className="ih-bag__body" d="M6 8h20l-2 30H8z" /><path className="ih-bag__cap" d="M10 4h12v5H10z" /></>,
    },
    {
      what: `${f.bottles} bottles`, each: `${f.bottleG.toLocaleString("en-US")} g each`,
      icon: <path className="ih-bag__sauce" d="M13 2h6v6l4 5v25a2 2 0 0 1-2 2H11a2 2 0 0 1-2-2V13l4-5z" />,
    },
    {
      what: `${f.cups} cups`, each: `${f.cupOz} oz each`,
      icon: <><path className="ih-bag__sauce" d="M7 16h18l-2.5 16h-13z" /><rect className="ih-bag__cap" x="5" y="12" width="22" height="4" rx="2" /></>,
    },
  ]
  return (
    <div
      className="ih-draw ih-bag"
      data-drawing="bag"
      role="img"
      aria-label={`A ${f.bagLb} lb bag fills about ${f.bottles} bottles or ${f.cups} sauce cups`}
      style={{ "--at": at } as CSSProperties}
    >
      {cells.map((c, j) => (
        <span key={c.what} className="ih-bag__step">
          {j > 0 ? <span className="ih-bag__eq" aria-hidden="true">=</span> : null}
          <span className="ih-bag__cell" data-cell="" style={{ "--j": j } as CSSProperties}>
            <svg aria-hidden="true" width="32" height="42" viewBox="0 0 32 42">{c.icon}</svg>
            <b>{c.what}</b>
            <span className="ih-draw__quiet">{c.each}</span>
          </span>
        </span>
      ))}
    </div>
  )
}

// ---------------------------------------------------------------- lettuce and tomatoes

const CASE_ICON = <><rect className="ih-bag__body" x="3" y="14" width="26" height="22" rx="2" /><rect className="ih-bag__cap" x="1" y="9" width="30" height="7" rx="2" /></>
const PACK_ICONS: Record<PackBreakdown["kind"], ReactNode[]> = {
  lettuce: [
    CASE_ICON,
    <><circle className="ih-pack__leaf" cx="16" cy="24" r="13" /><path className="ih-pack__vein" d="M16 37V20M16 30l-7-7M16 27l7-7" /></>,
    <><path className="ih-pack__leaf" d="M16 6c9 6 12 14 9 21-2 5-6 7-9 10-3-3-7-5-9-10C4 20 7 12 16 6z" /><path className="ih-pack__vein" d="M16 37V14M16 28l-5-5M16 24l5-5" /></>,
  ],
  tomato: [
    CASE_ICON,
    <><circle className="ih-bag__sauce" cx="16" cy="25" r="12" /><path className="ih-pack__stem" d="M10 13l6 3 6-3-3 5h-6z" /></>,
    <><circle className="ih-bag__sauce" cx="16" cy="24" r="12" /><circle className="ih-pack__seed" cx="11" cy="21" r="3" /><circle className="ih-pack__seed" cx="21" cy="21" r="3" /><circle className="ih-pack__seed" cx="16" cy="30" r="3" /></>,
  ],
}

/** One case down to leaves or slices, drawn like the sauce bag, inside an opened item. */
export function PackDrawing({ pack }: { pack: PackBreakdown }) {
  return (
    <div className="ih-draw ih-bag" data-drawing="pack" role="img" aria-label={pack.steps.map((s) => `${s.what}, ${s.each}`).join("; ")}>
      {pack.steps.map((s, j) => (
        <span key={s.what} className="ih-bag__step">
          {j > 0 ? <span className="ih-bag__eq" aria-hidden="true">=</span> : null}
          <span className="ih-bag__cell">
            <svg aria-hidden="true" width="32" height="42" viewBox="0 0 32 42">{PACK_ICONS[pack.kind][j]}</svg>
            <b>{s.what}</b>
            <span className="ih-draw__quiet">{s.each}</span>
          </span>
        </span>
      ))}
    </div>
  )
}

// ---------------------------------------------------------------- the map

/** Every drawing, by the item it is for. One entry an item; the first match wins. */
const UNIT_DRAWINGS: ReadonlyArray<UnitDrawingEntry> = [
  {
    kind: "slicer",
    match: /\bfresh tomato\b/i,
    place: "after",
    draw: (row, at) => {
      const f = slicerFigures(row.trimNote)
      return f ? <SlicerDrawing {...f} at={at} /> : null
    },
  },
  {
    // The bag itself, not the pre-filled cups ("… house sauce cup 1.5 oz").
    kind: "bag",
    match: /^chris & eddy's house sauce$/i,
    place: "top",
    draw: (_row, at) => <BagDrawing at={at} />,
  },
]

/** The drawing for an item, or null when it has none. */
export function unitDrawingFor(row: Pick<MissingRow, "rawName">): UnitDrawingEntry | null {
  const name = row.rawName.trim().replace(/\s+/g, " ")
  return UNIT_DRAWINGS.find((d) => d.match.test(name)) ?? null
}
