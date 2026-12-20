import { createHmac, timingSafeEqual } from "node:crypto"

/** The sign-in cookie: "issued-at.signature", good for 30 days. */
export const COOKIE = "leaders_pin"
export const MAX_AGE = 60 * 60 * 24 * 30

function secret(): string {
  const s = process.env.LEADERS_SECRET
  if (!s || s.length < 16) throw new Error("LEADERS_SECRET is not set")
  return s
}

function sign(issued: string): string {
  return createHmac("sha256", secret()).update(`leaders:${issued}`).digest("base64url")
}

export function makeToken(now = Date.now()): string {
  const issued = String(now)
  return `${issued}.${sign(issued)}`
}

export function tokenOk(token: string | undefined, now = Date.now()): boolean {
  if (!token) return false
  const [issued, sig] = token.split(".")
  if (!issued || !sig || !/^\d+$/.test(issued)) return false
  const age = now - Number(issued)
  if (age < 0 || age > MAX_AGE * 1000) return false
  const want = Buffer.from(sign(issued))
  const got = Buffer.from(sig)
  return want.length === got.length && timingSafeEqual(want, got)
}

export function pinOk(typed: string): boolean {
  const pin = process.env.LEADERS_PIN
  if (!pin) return false
  const a = Buffer.from(typed.trim())
  const b = Buffer.from(pin)
  return a.length === b.length && timingSafeEqual(a, b)
}
