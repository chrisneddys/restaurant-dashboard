import { afterEach, describe, expect, it, vi } from "vitest"
import { GET, OPTIONS } from "@/app/api/tv/player/[version]/route"
import { PLAYER_VERSION } from "@/lib/screens/limits"

const call = (v: string) => GET(new Request(`https://dashboard.chrisneddys.com/api/tv/player/${v}`), { params: Promise.resolve({ version: v }) })

afterEach(() => vi.unstubAllEnvs())

describe("the player a TV's app downloads", () => {
  it("serves the deployed player for its own version, cached for good, to any origin", async () => {
    const res = await call(PLAYER_VERSION)
    expect(res.status).toBe(200)
    expect(res.headers.get("content-type")).toContain("text/html")
    expect(res.headers.get("access-control-allow-origin")).toBe("*")
    expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, s-maxage=31536000, immutable")
    const html = await res.text()
    expect(html).toContain(`PLAYER = "${PLAYER_VERSION}"`)
    expect(html).toContain('var BASE = "https://dashboard.chrisneddys.com"')
    expect(html).toContain("$WEBAPIS/webapis/webapis.js")
  })
  it("has nothing for any other version", async () => {
    expect((await call("0")).status).toBe(404)
  })
  it("answers like every TV route once the service is shut down", async () => {
    vi.stubEnv("SERVICE_SHUTDOWN_AT", "2026-12-01")
    expect((await call(PLAYER_VERSION)).status).toBe(503)
  })
  it("answers the browser's preflight", () => {
    expect(OPTIONS().status).toBe(204)
  })
})
