import { describe, expect, it } from "vitest"
import { FLOW, layoutFlow, type FlowInput } from "@/lib/counter/usage-flow"

const input = (shares: Record<string, Record<string, number>>): FlowInput => ({
  sources: ["tv", "dashboard", "phone", "crew", "sync", "ask"].map((key) => ({ key, label: key, sub: "" })),
  resources: Object.entries(shares).map(([key, s]) => ({ key, label: key, sub: "", shares: s })),
})

const FULL = input({
  cpu: { tv: 0.1, dashboard: 0.3, phone: 0.2, crew: 0.3, sync: 0.05, ask: 0.05 },
  db: { tv: 0.02, dashboard: 0.4, phone: 0.2, crew: 0.2, sync: 0.18 },
  redis: { tv: 0.6, dashboard: 0.1, crew: 0.3 },
  calls: { tv: 0.5, dashboard: 0.1, phone: 0.1, crew: 0.2, sync: 0.05 },
})

describe("layoutFlow", () => {
  it("gives every resource the same height, stacked top to bottom without overlap", () => {
    const f = layoutFlow(FULL)
    const hs = f.resources.map((r) => r.h)
    expect(new Set(hs.map((h) => h.toFixed(3))).size).toBe(1)
    for (let i = 1; i < f.resources.length; i++) {
      expect(f.resources[i].y).toBeGreaterThanOrEqual(f.resources[i - 1].y + f.resources[i - 1].h)
    }
    expect(f.resources.at(-1)!.y + f.resources.at(-1)!.h).toBeLessThanOrEqual(f.h)
  })

  it("draws each band as thick as the source's share of that resource", () => {
    const f = layoutFlow(FULL)
    const r = f.resources[0].h
    const band = f.bands.find((b) => b.source === "dashboard" && b.resource === "cpu")!
    expect(band.thickness).toBeCloseTo(0.3 * r, 6)
    // A source's node is as tall as all its bands together.
    const tv = f.sources.find((s) => s.key === "tv")!
    const tvBands = f.bands.filter((b) => b.source === "tv").reduce((n, b) => n + b.thickness, 0)
    expect(tv.h).toBeCloseTo(tvBands, 6)
  })

  it("keeps source nodes in order with no overlap, inside the drawing", () => {
    const f = layoutFlow(FULL)
    for (let i = 1; i < f.sources.length; i++) {
      expect(f.sources[i].y).toBeGreaterThanOrEqual(f.sources[i - 1].y + f.sources[i - 1].h)
    }
    expect(f.sources[0].y).toBeGreaterThanOrEqual(0)
    expect(f.sources.at(-1)!.y + f.sources.at(-1)!.h).toBeLessThanOrEqual(f.h)
  })

  it("lays bands into a resource top to bottom in source order, never past its node", () => {
    const f = layoutFlow(FULL)
    for (const res of f.resources) {
      const into = f.bands.filter((b) => b.resource === res.key)
      let y = res.y
      for (const b of into) {
        expect(b.y1).toBeCloseTo(y, 6)
        y += b.thickness
      }
      expect(y).toBeLessThanOrEqual(res.y + res.h + 1e-9)
    }
  })

  it("draws a path that starts on the source node and ends on the resource node", () => {
    const f = layoutFlow(FULL)
    const b = f.bands[0]
    expect(b.d.startsWith(`M${FLOW.left},${b.y0.toFixed(1)} `)).toBe(true)
    expect(b.d).toContain(`${FLOW.right},${b.y1.toFixed(1)}`)
    expect(b.d.endsWith("Z")).toBe(true)
    expect(b.mid.startsWith(`M${FLOW.left},${(b.y0 + b.thickness / 2).toFixed(1)} `)).toBe(true)
  })

  it("keeps labels far enough apart to read, even for tiny sources", () => {
    const f = layoutFlow(FULL)
    for (let i = 1; i < f.sources.length; i++) {
      expect(f.sources[i].labelY - f.sources[i - 1].labelY).toBeGreaterThanOrEqual(FLOW.labelGap - 1e-9)
    }
    expect(f.sources.at(-1)!.labelY).toBeLessThanOrEqual(f.h)
  })

  it("draws nothing for an empty day, with no NaN anywhere", () => {
    const f = layoutFlow(input({ cpu: {}, db: {}, redis: {}, calls: {} }))
    expect(f.bands).toEqual([])
    expect(JSON.stringify(f)).not.toMatch(/NaN|Infinity|null/)
    expect(f.sources).toHaveLength(6)
  })

  it("leaves room in a resource for what is not drawn (sign-in and other)", () => {
    const f = layoutFlow(input({ calls: { tv: 0.5 } }))
    const into = f.bands.filter((b) => b.resource === "calls")
    expect(into).toHaveLength(1)
    expect(into[0].thickness).toBeCloseTo(f.resources[0].h / 2, 6)
  })
})
