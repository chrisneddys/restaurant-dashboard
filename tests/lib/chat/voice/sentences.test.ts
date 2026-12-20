import { describe, it, expect } from "vitest"
import { SentenceSplitter, speakable } from "@/lib/chat/voice/sentences"

/** Feed text in small random-ish slices, the way a model streams it. */
function stream(text: string, size = 3): string[] {
  const s = new SentenceSplitter()
  const out: string[] = []
  for (let i = 0; i < text.length; i += size) out.push(...s.push(text.slice(i, i + size)))
  out.push(...s.flush())
  return out
}

describe("SentenceSplitter", () => {
  it("emits the first sentence as soon as the next character proves it ended", () => {
    const s = new SentenceSplitter()
    expect(s.push("Sales were $12,430 yesterday.")).toEqual([])
    expect(s.push(" Labor")).toEqual(["Sales were $12,430 yesterday."])
    expect(s.push(" was 28%.")).toEqual([])
    expect(s.flush()).toEqual(["Labor was 28%."])
  })

  it("does not split on decimals, abbreviations, initials or e.g.", () => {
    expect(stream("Food cost was 31.4% vs. 29.8% last week. Dr. J. Smith called, e.g. about St. Louis. Done.")).toEqual([
      "Food cost was 31.4% vs. 29.8% last week.",
      "Dr. J. Smith called, e.g. about St. Louis.",
      "Done.",
    ])
  })

  it("speaks list items and drops markdown, tables and code", () => {
    const md = [
      "## Yesterday",
      "",
      "1. **Hollywood** sold $4,210.",
      "2. Glendale sold `$3,900`.",
      "- See [the P&L](https://x.test/pnl) for more",
      "| Store | Sales |",
      "|---|---|",
      "| Hollywood | 4210 |",
      "```",
      "SELECT 1. FROM x",
      "```",
      "That's it!",
    ].join("\n")
    expect(stream(md, 5)).toEqual([
      "Yesterday",
      "Hollywood sold $4,210.",
      "Glendale sold $3,900.",
      "See the P&L for more",
      "That's it!",
    ])
  })

  it("keeps question and exclamation marks and closing quotes", () => {
    expect(stream('Want the breakdown? He said "yes." Great!')).toEqual([
      "Want the breakdown?",
      'He said "yes."',
      "Great!",
    ])
  })

  it("splits a very long run at a pause so the voice is not kept waiting", () => {
    const long = "Hollywood, Glendale, Van Nuys, " .repeat(12)
    const s = new SentenceSplitter()
    const out = s.push(long)
    expect(out.length).toBeGreaterThan(0)
    expect(out[0].length).toBeLessThanOrEqual(240)
    expect(out[0].endsWith(",")).toBe(true)
  })

  it("reset drops everything pending", () => {
    const s = new SentenceSplitter()
    s.push("Half a sent")
    s.reset()
    expect(s.flush()).toEqual([])
  })
})

describe("speakable", () => {
  it("returns null for punctuation-only pieces", () => {
    expect(speakable("---")).toBeNull()
    expect(speakable("**")).toBeNull()
  })
  it("reads #1 as number 1 and arrows as 'to'", () => {
    expect(speakable("#1 seller -> Burrito")).toBe("number 1 seller to Burrito")
  })
})
