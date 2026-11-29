/**
 * The geometry of the Usage page's flow drawing: sources on the left, the
 * resources they use on the right, one band per source and resource as thick
 * as that source's share of it. Pure, so it is tested without a browser.
 *
 * Every resource gets the same height on the right, so a band's thickness
 * compares shares, not totals (a day's Redis commands and its CPU minutes
 * have no common unit). A source's node on the left is as tall as all its
 * bands together. Shares need not add up to 1: what is not drawn (sign-in
 * and other pages) is left as empty room at the foot of each resource.
 */
export const FLOW = {
  w: 760,
  h: 320,
  /** x where bands leave the source nodes, and where they reach the resources. */
  left: 170,
  right: 590,
  pad: 8,
  sourceGap: 8,
  resourceGap: 14,
  node: 8,
  /** The smallest distance between two source labels (name plus one line under it). */
  labelGap: 30,
  /** A source with nothing today still gets a sliver so its label has a place. */
  minNode: 2,
} as const

export type FlowInput = {
  sources: { key: string; label: string; sub: string }[]
  resources: { key: string; label: string; sub: string; shares: Record<string, number> }[]
}

export type FlowNode = { key: string; label: string; sub: string; y: number; h: number; labelY: number }
export type FlowBand = {
  source: string
  resource: string
  thickness: number
  /** Top of the band where it leaves the source, and where it reaches the resource. */
  y0: number
  y1: number
  /** The filled band. */
  d: string
  /** The band's middle line, for the moving dashes. */
  mid: string
}
export type FlowLayout = { w: number; h: number; sources: FlowNode[]; resources: FlowNode[]; bands: FlowBand[] }

const f1 = (n: number) => n.toFixed(1)
const share = (n: number | undefined) => (typeof n === "number" && Number.isFinite(n) && n > 0 ? Math.min(1, n) : 0)

function curve(y0: number, y1: number): string {
  const c = (FLOW.left + FLOW.right) / 2
  return `C${c},${f1(y0)} ${c},${f1(y1)} ${FLOW.right},${f1(y1)}`
}

/** Spread label positions so no two are closer than `gap`, staying inside [min, max]. */
function spread(centres: number[], gap: number, min: number, max: number): number[] {
  const out = [...centres]
  for (let i = 0; i < out.length; i++) out[i] = Math.max(out[i], i === 0 ? min : out[i - 1] + gap)
  for (let i = out.length - 1; i >= 0; i--) out[i] = Math.min(out[i], i === out.length - 1 ? max : out[i + 1] - gap)
  return out
}

export function layoutFlow(input: FlowInput): FlowLayout {
  const n = input.resources.length
  const rh = n > 0 ? (FLOW.h - 2 * FLOW.pad - (n - 1) * FLOW.resourceGap) / n : 0
  const resources: FlowNode[] = input.resources.map((r, i) => {
    const y = FLOW.pad + i * (rh + FLOW.resourceGap)
    return { key: r.key, label: r.label, sub: r.sub, y, h: rh, labelY: y + rh / 2 }
  })

  // Each source's thickness into each resource.
  const t = input.sources.map((s) => input.resources.map((r) => share(r.shares[s.key]) * rh))
  const heights = t.map((row) => row.reduce((a, b) => a + b, 0))
  const drawn = heights.map((h) => Math.max(h, FLOW.minNode))
  const total = drawn.reduce((a, b) => a + b, 0) + Math.max(0, input.sources.length - 1) * FLOW.sourceGap
  let y = Math.max(FLOW.pad, (FLOW.h - total) / 2)
  const tops = drawn.map((h) => {
    const top = y
    y += h + FLOW.sourceGap
    return top
  })
  const labels = spread(
    tops.map((top, i) => top + drawn[i] / 2 - 6),
    FLOW.labelGap,
    14,
    FLOW.h - 18,
  )
  const sources: FlowNode[] = input.sources.map((s, i) => ({
    key: s.key,
    label: s.label,
    sub: s.sub,
    y: tops[i],
    h: heights[i] > 0 ? heights[i] : FLOW.minNode,
    labelY: labels[i],
  }))

  // Where the next band starts, at each source node and each resource node.
  const atSource = tops.map((top) => top)
  const atResource = resources.map((r) => r.y)
  const bands: FlowBand[] = []
  input.sources.forEach((s, i) => {
    input.resources.forEach((r, j) => {
      const th = t[i][j]
      if (!(th > 0)) return
      const y0 = atSource[i]
      atSource[i] += th
      bands.push({ source: s.key, resource: r.key, thickness: th, y0, y1: 0, d: "", mid: "" })
    })
  })
  // Into each resource, bands stack in source order.
  for (const [j, r] of input.resources.entries()) {
    for (const b of bands) {
      if (b.resource !== r.key) continue
      b.y1 = atResource[j]
      atResource[j] += b.thickness
    }
  }
  for (const b of bands) {
    const b0 = b.y0 + b.thickness
    const b1 = b.y1 + b.thickness
    const c = (FLOW.left + FLOW.right) / 2
    // Out along the top edge, down the resource's side, and back along the bottom edge.
    b.d = `M${FLOW.left},${f1(b.y0)} ${curve(b.y0, b.y1)} L${FLOW.right},${f1(b1)} C${c},${f1(b1)} ${c},${f1(b0)} ${FLOW.left},${f1(b0)} Z`
    const m0 = b.y0 + b.thickness / 2
    const m1 = b.y1 + b.thickness / 2
    b.mid = `M${FLOW.left},${f1(m0)} ${curve(m0, m1)}`
  }
  return { w: FLOW.w, h: FLOW.h, sources, resources, bands }
}
