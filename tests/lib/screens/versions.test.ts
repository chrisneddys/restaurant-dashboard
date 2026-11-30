import { describe, expect, it } from "vitest"
import { compareVersions, drawsFullHd, tvVersions } from "@/lib/screens/core"

describe("what a TV says it runs", () => {
  it("reads the app and player versions from the label", () => {
    expect(tvVersions("Tizen 7.0 · 1920x1080 · app 3.3.0 · player 6")).toEqual({ app: "3.3.0", player: "6", skipped: null })
  })
  it("reads a version the TV skipped after it failed to start", () => {
    expect(tvVersions("Tizen 7.0 · 1920x1080 · app 3.3.0 · player 6 · skipped 7")).toEqual({ app: "3.3.0", player: "6", skipped: "7" })
  })
  it("knows nothing from an older TV's label", () => {
    expect(tvVersions("Tizen 7.0 · 1920x1080")).toEqual({ app: null, player: null, skipped: null })
    expect(tvVersions(null)).toEqual({ app: null, player: null, skipped: null })
  })
  it("a browser has a player but no app", () => {
    expect(tvVersions("Browser · 1920x1080 · player 6")).toEqual({ app: null, player: "6", skipped: null })
  })
  it("still sees the drawing size in the longer label", () => {
    expect(drawsFullHd("Tizen 7.0 · 1920x1080 · app 3.3.0 · player 6")).toBe(true)
  })
})

describe("comparing versions", () => {
  it("compares dotted numbers as numbers", () => {
    expect(compareVersions("3.10.0", "3.9.1")).toBeGreaterThan(0)
    expect(compareVersions("3.2.1", "3.3.0")).toBeLessThan(0)
    expect(compareVersions("6", "6")).toBe(0)
    expect(compareVersions("10", "9")).toBeGreaterThan(0)
    expect(compareVersions("3.3", "3.3.0")).toBe(0)
  })
})
