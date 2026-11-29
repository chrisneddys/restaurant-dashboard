import { describe, expect, it } from "vitest"
import { playerHtml } from "@/lib/screens/player-html"
import { TV_POLL_MS, TV_PUSHED_POLL_MS } from "@/lib/screens/limits"

const src = /\/\/ BEGIN nextWait([\s\S]*?)\/\/ END nextWait/.exec(playerHtml({ base: "", app: false }))![1]
type State = { sockUp: boolean; unpairedSince: number; now: object | null; skew?: number }
function wait(paired: boolean, s: State): number {
  const f = new Function(
    "sockUp", "PUSHED_POLL", "PAIRED_POLL", "UNPAIRED_POLL", "unpairedSince", "now", "skew", "UNPAIRED_SLOW_AFTER", "UNPAIRED_SLOW",
    `${src}; return nextWait`,
  )(s.sockUp, TV_PUSHED_POLL_MS, TV_POLL_MS, 5000, s.unpairedSince, s.now, s.skew ?? 0, 3_600_000, 60_000)
  return f(paired)
}
const code = (msLeft: number) => ({ paired: false, expiresAt: new Date(Date.now() + msLeft).toISOString() })
const HOUR = 3_600_000

describe("how long the TV waits before its next check", () => {
  it("a paired TV: exactly as before, 3 min with the socket and 30 s without", () => {
    for (const unpairedSince of [0, Date.now() - 5 * HOUR]) {
      expect(wait(true, { sockUp: true, unpairedSince, now: { paired: true } })).toBe(TV_PUSHED_POLL_MS)
      expect(wait(true, { sockUp: false, unpairedSince, now: { paired: true } })).toBe(TV_POLL_MS)
    }
  })

  it("a TV showing a code for under an hour: exactly as before, 5 s, or 30 s with the socket", () => {
    const s = { unpairedSince: Date.now() - 59 * 60_000, now: code(300_000) }
    expect(wait(false, { ...s, sockUp: false })).toBe(5000)
    expect(wait(false, { ...s, sockUp: true })).toBe(TV_POLL_MS)
    expect(wait(false, { sockUp: false, unpairedSince: 0, now: null })).toBe(5000)
  })

  it("a TV showing a code for over an hour slows to 1 min, or 3 min with the socket", () => {
    const s = { unpairedSince: Date.now() - 2 * HOUR, now: code(9 * 60_000) }
    expect(wait(false, { ...s, sockUp: false })).toBe(60_000)
    expect(wait(false, { ...s, sockUp: true })).toBe(TV_PUSHED_POLL_MS)
  })

  it("but always checks just after its code runs out, so a new code is up on time", () => {
    const s = { unpairedSince: Date.now() - 2 * HOUR, now: code(20_000) }
    const w = wait(false, { ...s, sockUp: true })
    expect(w).toBeGreaterThan(20_000)
    expect(w).toBeLessThanOrEqual(22_000)
  })

  it("never waits longer than the slow pace, even with a broken or passed expiry", () => {
    const old = Date.now() - 2 * HOUR
    expect(wait(false, { sockUp: false, unpairedSince: old, now: { paired: false, expiresAt: "nonsense" } })).toBe(60_000)
    expect(wait(false, { sockUp: false, unpairedSince: old, now: code(-5_000) })).toBe(60_000)
  })
})
