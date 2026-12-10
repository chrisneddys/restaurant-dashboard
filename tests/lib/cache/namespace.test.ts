import { describe, it, expect } from "vitest"
import { cacheNamespace } from "@/lib/cache/namespace"

const prod = "postgresql://u:p@ep-prod-pooler.example.neon.tech/neondb?sslmode=require"
const preview = "postgresql://u:p@ep-preview-pooler.example.neon.tech/neondb?sslmode=require"

describe("cacheNamespace", () => {
  it("leaves production's keys bare, so shipping it keeps production's cache", () => {
    expect(cacheNamespace({ VERCEL_ENV: "production", DATABASE_URL: prod })).toBe("")
  })

  it("keeps a preview on another database out of production's keys", () => {
    const ns = cacheNamespace({ VERCEL_ENV: "preview", DATABASE_URL: preview })
    expect(ns).toMatch(/^db-[0-9a-z]+:$/)
    expect(ns).not.toContain("neon.tech")
  })

  it("gives two databases two namespaces, and one database one, whatever the credentials", () => {
    const a = cacheNamespace({ VERCEL_ENV: "preview", DATABASE_URL: preview })
    const b = cacheNamespace({ VERCEL_ENV: "preview", DATABASE_URL: prod })
    const c = cacheNamespace({ DATABASE_URL: prod.replace("u:p", "x:y") })
    expect(a).not.toBe(b)
    expect(b).toBe(c)
  })

  it("is bare under test and with no database configured", () => {
    expect(cacheNamespace({ NODE_ENV: "test", DATABASE_URL: preview })).toBe("")
    expect(cacheNamespace({})).toBe("")
  })
})
