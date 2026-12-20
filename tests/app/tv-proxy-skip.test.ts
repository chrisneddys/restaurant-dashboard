import { readdirSync, statSync } from "node:fs"
import { join, relative, sep } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server"

vi.mock("next-auth/middleware", () => ({ withAuth: (f: unknown) => f }))

import { config } from "@/proxy"
import { tvShutDown } from "@/lib/screens/core"

// The matcher on main before the TV routes were taken out of it.
const BEFORE = { matcher: ["/((?!_next/static|_next/image|favicon.ico|manifest.webmanifest|icons/|splash/|menu-photos/|ingredient-photos/|[^/]+\\.(?:png|svg)$).*)"] }

const runs = (cfg: { matcher: string[] }, url: string) => unstable_doesMiddlewareMatch({ config: cfg, url })

/** Every route in src/app as a concrete URL: route groups dropped, a sample value in each dynamic segment. */
function everyRoute(dir = join(process.cwd(), "src/app")): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...everyRoute(p))
    else if (/^(page|route)\.(t|j)sx?$/.test(name)) {
      const segs = relative(join(process.cwd(), "src/app"), dir)
        .split(sep)
        .filter((s) => s && !/^\(.*\)$/.test(s) && !s.startsWith("@"))
        .map((s) => (s.startsWith("[[...") ? "a/b" : s.startsWith("[...") ? "a/b" : s.startsWith("[") ? "x1" : s))
      out.push("/" + segs.join("/"))
    }
  }
  return out
}

describe("the proxy skips the TVs, and nothing else changed", () => {
  it("does not run on a TV check-in, a TV picture or the /tv page", () => {
    for (const url of [
      "/api/tv/content",
      "/api/tv/content?live=1",
      "/api/tv/player/6",
      "/tv-app/stable/sssp_config.xml",
      "/tv-app/test/ChrisnEddysTV.wgt",
      "/api/tv/media/screens/acc/11111111-1111-1111-1111-111111111111.png",
      "/api/tv/media/screens/acc/11111111-1111-1111-1111-111111111111.png?fit=fhd",
      "/tv",
    ]) {
      expect(runs(BEFORE, url), url).toBe(true)
      expect(runs(config, url), url).toBe(false)
    }
  })

  it("runs on exactly the same routes as before, everywhere else in the app", () => {
    const routes = everyRoute()
    expect(routes.length).toBeGreaterThan(50)
    const changed = routes.filter((u) => runs(BEFORE, u) !== runs(config, u))
    expect(changed.sort()).toEqual(["/api/tv/content", "/api/tv/media/a/b", "/api/tv/player/x1", "/tv"])
  })

  it("does not run on the logo mark's static images", () => {
    for (const url of ["/brand/cne-c.webp", "/brand/cne-n.webp", "/brand/cne-e.webp"]) {
      expect(runs(config, url), url).toBe(false)
    }
    expect(runs(config, "/branding")).toBe(true)
  })

  it("still runs on paths that only look like the TV ones", () => {
    for (const url of ["/tvs", "/tv/other", "/api/tvx", "/api/tv", "/dashboard/screens", "/m/tv", "/api/stores"]) {
      expect(runs(config, url), url).toBe(runs(BEFORE, url))
    }
  })
})

describe("tvShutDown", () => {
  afterEach(() => vi.unstubAllEnvs())

  it("answers 503 while the service is shut down, as the proxy did, so the TV routes keep the gate", async () => {
    vi.stubEnv("SERVICE_SHUTDOWN_AT", "2026-12-01")
    const res = tvShutDown({ "Access-Control-Allow-Origin": "*" })!
    expect(res.status).toBe(503)
    expect(res.headers.get("access-control-allow-origin")).toBe("*")
    expect(await res.json()).toEqual({ error: "Service shut down", since: "2026-12-01" })
  })

  it("lets the request through otherwise, including an empty value (the proxy treats that as off too)", () => {
    vi.stubEnv("SERVICE_SHUTDOWN_AT", "")
    expect(tvShutDown()).toBeNull()
  })
})
