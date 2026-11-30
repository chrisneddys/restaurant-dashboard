import { afterEach, describe, expect, it, vi } from "vitest"
import { GET, OPTIONS } from "@/app/api/tv/player/[version]/route"
import { PLAYER_VERSION } from "@/lib/screens/limits"

const call = (v: string) => GET(new Request(`https://dashboard.chrisneddys.com/api/tv/player/${v}`), { params: Promise.resolve({ version: v }) })

afterEach(() => vi.unstubAllEnvs())

describe("the player a TV's app downloads", () => {
  it("serves the deployed player for its own version, cached for good, to any origin", async () => {
    vi.stubEnv("VERCEL_ENV", "production")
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
  it("in production always points the player at the dashboard, whatever host the request names", async () => {
    vi.stubEnv("VERCEL_ENV", "production")
    const req = new Request(`https://x.vercel.app/api/tv/player/${PLAYER_VERSION}`, { headers: { host: "x.vercel.app", "x-forwarded-host": "evil.example" } })
    const res = await GET(req, { params: Promise.resolve({ version: PLAYER_VERSION }) })
    expect(await res.text()).toContain('var BASE = "https://dashboard.chrisneddys.com"')
    expect(res.headers.get("cache-control")).toContain("immutable")
  })

  it("away from production, refuses a host that isn't a plain host name, and caches nothing", async () => {
    const bad = new Request(`http://0.0.0.0:3000/api/tv/player/${PLAYER_VERSION}`, { headers: { host: 'a"; alert(1); var BASE = "x' } })
    expect((await GET(bad, { params: Promise.resolve({ version: PLAYER_VERSION }) })).status).toBe(400)
    const ok = new Request(`http://0.0.0.0:3000/api/tv/player/${PLAYER_VERSION}`, { headers: { host: "192.168.1.246:3001" } })
    expect((await GET(ok, { params: Promise.resolve({ version: PLAYER_VERSION }) })).headers.get("cache-control")).toBe("no-store")
  })

  it("points the player at the address the TV asked on, not the server's own", async () => {
    const req = new Request(`http://0.0.0.0:3000/api/tv/player/${PLAYER_VERSION}`, { headers: { host: "192.168.1.246:3001" } })
    const html = await (await GET(req, { params: Promise.resolve({ version: PLAYER_VERSION }) })).text()
    expect(html).toContain('var BASE = "http://192.168.1.246:3001"')
    const proxied = new Request(`http://internal/api/tv/player/${PLAYER_VERSION}`, { headers: { host: "internal", "x-forwarded-host": "dashboard.chrisneddys.com", "x-forwarded-proto": "https" } })
    expect(await (await GET(proxied, { params: Promise.resolve({ version: PLAYER_VERSION }) })).text()).toContain('var BASE = "https://dashboard.chrisneddys.com"')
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
