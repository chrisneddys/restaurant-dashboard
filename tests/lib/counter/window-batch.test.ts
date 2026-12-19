import { describe, expect, it, vi } from "vitest"

// A render's `cache`: one value for the whole test file, like one request.
vi.mock("react", async (orig) => {
  const actual = await orig<typeof import("react")>()
  return {
    ...actual,
    cache: <T extends (...a: never[]) => unknown>(fn: T) => {
      let v: unknown
      let set = false
      return ((...a: never[]) => {
        if (!set) {
          v = fn(...a)
          set = true
        }
        return v
      }) as T
    },
  }
})

import { batchedWindows } from "@/lib/counter/window-batch"

type W = [string, string]

describe("batchedWindows", () => {
  it("reads every distinct window asked for in one call, each caller its own rows as its own copy", async () => {
    const loadMany = vi.fn(async (ws: W[]) => ws.map(([a, b]) => [{ a, b, n: 0 }]))
    const ask = (w: W) => batchedWindows({ group: "g1", window: w, key: (x) => x.join("|"), loadMany })
    const [now, prior, nowAgain] = await Promise.all([
      ask(["2026-11-19", "2026-11-19"]),
      ask(["2026-11-12", "2026-11-12"]),
      ask(["2026-11-19", "2026-11-19"]),
    ])
    expect(loadMany).toHaveBeenCalledTimes(1)
    expect(loadMany.mock.calls[0][0]).toEqual([
      ["2026-11-19", "2026-11-19"],
      ["2026-11-12", "2026-11-12"],
    ])
    expect(now).toEqual([{ a: "2026-11-19", b: "2026-11-19", n: 0 }])
    expect(prior).toEqual([{ a: "2026-11-12", b: "2026-11-12", n: 0 }])
    expect(nowAgain).toEqual(now)
    now[0].n = 1
    expect(nowAgain[0].n).toBe(0)
  })

  it("keeps groups apart and rejects every caller of a failed read", async () => {
    const ok = vi.fn(async (ws: W[]) => ws.map(() => [1]))
    const bad = vi.fn(async () => {
      throw new Error("down")
    })
    const a = batchedWindows({ group: "g2", window: ["x", "y"] as W, key: (x) => x.join("|"), loadMany: ok })
    const b = batchedWindows<W, number>({ group: "g3", window: ["x", "y"], key: (x) => x.join("|"), loadMany: bad })
    await expect(a).resolves.toEqual([1])
    await expect(b).rejects.toThrow("down")
    expect(ok).toHaveBeenCalledTimes(1)
  })
})
