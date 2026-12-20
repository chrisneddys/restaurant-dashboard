import { beforeEach, describe, expect, it } from "vitest"
import { MAX_AGE, makeToken, pinOk, tokenOk } from "../src/lib/pin"

beforeEach(() => {
  process.env.LEADERS_SECRET = "test-secret-0123456789"
  process.env.LEADERS_PIN = "1001"
})

describe("PIN", () => {
  it("accepts only the right PIN", () => {
    expect(pinOk("1001")).toBe(true)
    expect(pinOk(" 1001 ")).toBe(true)
    expect(pinOk("1002")).toBe(false)
    expect(pinOk("")).toBe(false)
  })
  it("refuses everything when no PIN is set", () => {
    delete process.env.LEADERS_PIN
    expect(pinOk("1001")).toBe(false)
  })
})

describe("sign-in cookie", () => {
  it("accepts its own token and refuses a forged or old one", () => {
    const now = 1_766_000_000_000
    const t = makeToken(now)
    expect(tokenOk(t, now + 1000)).toBe(true)
    expect(tokenOk(t.replace(/.$/, (c) => (c === "A" ? "B" : "A")), now)).toBe(false)
    expect(tokenOk(`${now + 5}.${t.split(".")[1]}`, now + 10)).toBe(false)
    expect(tokenOk(t, now + MAX_AGE * 1000 + 1)).toBe(false)
    expect(tokenOk(undefined)).toBe(false)
  })
  it("refuses a token signed with another secret", () => {
    const t = makeToken(1000)
    process.env.LEADERS_SECRET = "another-secret-0123456789"
    expect(tokenOk(t, 2000)).toBe(false)
  })
})
