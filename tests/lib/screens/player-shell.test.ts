import { describe, expect, it, vi } from "vitest"
import { createHash } from "node:crypto"
import { JSDOM } from "jsdom"
import { DASHBOARD_ORIGIN, playerHtml } from "@/lib/screens/player-html"
import { PLAYER_VERSION } from "@/lib/screens/limits"

/**
 * The player inside the Samsung app talks to the shell that runs it
 * (tizen-app/index.html, shell-html.ts): it says when it has started, asks
 * for the deployed player when a check-in names another, and labels itself
 * with both versions. Run here in jsdom with a fake network.
 */

/**
 * Bump PLAYER_VERSION (limits.ts) whenever the player changes, then put the
 * new fingerprint here. A TV caches each version for good and only fetches a
 * new number, so a change without a bump never reaches the TVs.
 */
const FINGERPRINTS: Record<string, string> = {
  "6": "f5d9b1e129078e83f5ed104d2039151531998b2f",
}

type Shell = { app: string; player: string; skipped: string | null; healthy: () => void; update: (v: string) => void; retry?: () => void }

type Net = "ok" | "offline" | "garbled" | "error"

async function start(opts: { shell?: Shell | null; player: string; net?: Net | Net[] }) {
  const sent: Record<string, string>[] = []
  const dom = new JSDOM(playerHtml({ base: DASHBOARD_ORIGIN, app: true }), {
    runScripts: "dangerously",
    url: "https://tv.invalid/",
    beforeParse(w) {
      const win = w as unknown as Record<string, unknown>
      if (opts.shell) win.cneShell = opts.shell
      win.XMLHttpRequest = class {
        status = 0
        responseText = ""
        response: unknown = null
        timeout = 0
        responseType = ""
        headers: Record<string, string> = {}
        onload: (() => void) | null = null
        onerror: (() => void) | null = null
        ontimeout: (() => void) | null = null
        onabort: (() => void) | null = null
        open() {}
        abort() {}
        setRequestHeader(k: string, v: string) { this.headers[k] = v }
        send() {
          sent.push(this.headers)
          setTimeout(() => {
            const net = Array.isArray(opts.net) ? (opts.net[sent.length - 1] ?? "ok") : (opts.net ?? "ok")
            if (net === "offline") return this.onerror?.()
            this.status = net === "error" ? 500 : 200
            this.responseText = net === "garbled" ? "<html>not an answer" : JSON.stringify({ paired: false, code: "123456", expiresAt: new Date(Date.now() + 600_000).toISOString(), player: opts.player, qr: [], push: null })
            this.onload?.()
          }, 0)
        }
      }
    },
  })
  await vi.waitFor(() => expect(sent.length).toBeGreaterThan(0))
  await new Promise((r) => setTimeout(r, 20))
  return { dom, sent }
}

const shell = (over: Partial<Shell> = {}): Shell => ({ app: "3.3.0", player: PLAYER_VERSION, skipped: null, healthy: vi.fn(), update: vi.fn(), ...over })

describe("the player and the app's shell", () => {
  it("a changed player has a new version number", () => {
    const sum = createHash("sha1").update(playerHtml({ base: DASHBOARD_ORIGIN, app: true })).digest("hex")
    // If this fails: you changed the player. Bump PLAYER_VERSION and add its fingerprint above.
    expect(FINGERPRINTS[PLAYER_VERSION]).toBe(sum)
  })

  it("tells the shell it started once its first check-in is answered and shown", async () => {
    const s = shell()
    await start({ shell: s, player: PLAYER_VERSION })
    expect(s.healthy).toHaveBeenCalledTimes(1)
  })

  it("tells the shell it started when the TV has no internet, so an offline restart keeps an update", async () => {
    const s = shell()
    await start({ shell: s, player: PLAYER_VERSION, net: "offline" })
    expect(s.healthy).toHaveBeenCalledTimes(1)
  })

  it("does not, when its check-in reaches the dashboard and fails, so a player that can't check in is undone", async () => {
    for (const net of ["garbled", "error"] as const) {
      const s = shell()
      await start({ shell: s, player: PLAYER_VERSION, net })
      expect(s.healthy, net).not.toHaveBeenCalled()
    }
  })

  it("before it has said it started, tries a failed check-in again within seconds, not 30", async () => {
    const s = shell()
    const { sent } = await start({ shell: s, player: PLAYER_VERSION, net: ["error", "ok"] })
    expect(s.healthy).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(sent.length).toBe(2), { timeout: 4500 })
    await vi.waitFor(() => expect(s.healthy).toHaveBeenCalledTimes(1))
  })

  it("Check for changes now clears a skipped version, then checks", () => {
    const js = /<script>([\s\S]*?)<\/script>/.exec(playerHtml({ base: DASHBOARD_ORIGIN, app: true }))![1]
    expect(js).toMatch(/\["Check for changes now", function \(\) \{ if \(SHELL && SHELL\.retry\) try \{ SHELL\.retry\(\); \} catch \(e\) \{\} poll\(\); \}\]/)
  })

  it("asks the shell for the deployed player when a check-in names another", async () => {
    const s = shell()
    await start({ shell: s, player: "99" })
    expect(s.update).toHaveBeenCalledWith("99")
  })

  it("asks for nothing while it is the deployed player", async () => {
    const s = shell()
    await start({ shell: s, player: PLAYER_VERSION })
    expect(s.update).not.toHaveBeenCalled()
  })

  it("labels itself with the app and player it runs, and a version it skipped", async () => {
    const { sent } = await start({ shell: shell({ skipped: "7" }), player: PLAYER_VERSION })
    expect(sent[0]["x-screen-device"]).toMatch(/ · app 3\.3\.0 · player 6 · skipped 7$/)
  })

  it("an app from before the shell keeps working, and still says which player it is", async () => {
    const errors: unknown[] = []
    const { dom, sent } = await start({ shell: null, player: "99" })
    dom.window.addEventListener("error", (e: unknown) => errors.push(e))
    await new Promise((r) => setTimeout(r, 20))
    expect(errors).toEqual([])
    expect(sent[0]["x-screen-device"]).toMatch(/ · player 6$/)
    expect(sent[0]["x-screen-device"]).not.toContain("app ")
  })
})
