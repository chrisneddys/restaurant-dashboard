import { describe, expect, it, vi } from "vitest"
import vm from "node:vm"
import { parse } from "acorn"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { SHELL_KEYS, HEALTH_MS, shellHtml } from "@/lib/screens/shell-html"
import { DASHBOARD_ORIGIN, playerHtml } from "@/lib/screens/player-html"

/**
 * The Samsung app is this shell: it runs the last good player saved on the TV
 * and swaps in newer ones. Run here in a sandbox standing in for a TV: its
 * storage, its network and its timers.
 */

const BASE = "https://dash.test"
/** A player from 6 on: it talks to the shell. */
const player = (v: string) => `<!doctype html><html><head><title>p</title></head><body><script>var BASE = "${BASE}", APP = true, PLAYER = "${v}", SHELL = window.cneShell;</script></body></html>`
/** A player from before the shell (5 and the 2026-11-29 test copies): it never asks the shell for an update. */
const prePlayer = (v: string) => `<!doctype html><html><head><title>p</title></head><body><script>var BASE = "${BASE}", APP = true, PLAYER = "${v}";</script></body></html>`

type Req = { url: string; respond: (status: number, body?: string) => void; fail: () => void }

/** `packaged`: the player.html inside the app (null: missing). It is read from the package, not the network. */
function tv(storage = new Map<string, string>(), opts: { full?: boolean; packaged?: string | null } = {}) {
  const packaged = opts.packaged === undefined ? player("6") : opts.packaged
  const requests: Req[] = []
  const timers: { at: number; fn: () => void }[] = []
  let clock = 1_000_000
  let written = ""
  const reload = vi.fn()
  const banners: string[] = []
  const bootEl = { textContent: "Starting the menu" }
  let loaded: (() => void)[] = []

  class XHR {
    status = 0
    responseText = ""
    timeout = 0
    url = ""
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    ontimeout: (() => void) | null = null
    open(_m: string, url: string) { this.url = url }
    send() {
      if (this.url === "player.html") {
        if (packaged === null) this.onerror?.()
        else { this.status = 200; this.responseText = packaged; this.onload?.() }
        return
      }
      requests.push({
        url: this.url,
        respond: (status, body = "") => { this.status = status; this.responseText = body; this.onload?.() },
        fail: () => this.onerror?.(),
      })
    }
  }
  function context() {
    const el = () => {
      const node = { style: {} as Record<string, string>, innerHTML: "", textContent: "", setAttribute() {}, appendChild() {}, get text() { return node.innerHTML + node.textContent } }
      return node
    }
    const body = { appendChild: (n: { innerHTML: string }) => banners.push(n.innerHTML) }
    const ctx: Record<string, unknown> = {
      localStorage: {
        getItem: (k: string) => (storage.has(k) ? storage.get(k)! : null),
        setItem: (k: string, v: string) => {
          if (opts.full && String(v).length > 200 && k !== SHELL_KEYS.pendingHtml) throw new Error("QuotaExceededError")
          storage.set(k, String(v))
        },
        removeItem: (k: string) => void storage.delete(k),
      },
      XMLHttpRequest: XHR,
      setTimeout: (fn: () => void, ms: number) => timers.push({ at: clock + ms, fn }),
      clearTimeout: () => {},
      Date: { now: () => clock },
      JSON,
      location: { reload },
      document: {
        body,
        open: () => { written = "" },
        write: (h: string) => { written += h },
        close: () => {},
        createElement: el,
        getElementById: (id: string) => (id === "boot" ? bootEl : el()),
        addEventListener: () => {},
        readyState: "loading",
      },
      addEventListener: (type: string, fn: () => void) => { if (type === "load") loaded.push(fn) },
    }
    ctx.window = ctx
    return vm.createContext(ctx)
  }
  const script = (html: string) => [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1])
  return {
    storage, requests, reload, banners, bootEl,
    get written() { return written },
    /** Start the app: run the shell page. */
    boot(app = "3.3.0", { finishLoading = true } = {}) {
      written = ""
      loaded = []
      const ctx = context()
      vm.runInContext(script(shellHtml({ base: BASE, app }))[0], ctx)
      if (!finishLoading) return
      ;(ctx.document as { readyState: string }).readyState = "complete"
      for (const fn of loaded.splice(0)) fn()
    },
    /** Run what the shell wrote (its injected script), as the TV would. Returns window.cneShell. */
    runWritten() {
      const ctx = context()
      for (const js of script(written)) if (js.includes("cneShell")) vm.runInContext(js, ctx)
      return ctx.cneShell as { app: string; player: string; skipped: string | null; healthy(): void; update(v: string): void; retry(): void }
    },
    advance(ms: number) {
      clock += ms
      for (const t of timers.splice(0).sort((a, b) => a.at - b.at)) {
        if (t.at <= clock) t.fn()
        else timers.push(t)
      }
    },
  }
}

describe("the app's shell", () => {
  it("first start: runs the player packaged with it, with the shell's handle put in before the player's script", () => {
    const t = tv()
    t.boot()
    expect(t.requests).toEqual([])
    expect(t.written.indexOf("cneShell")).toBeGreaterThan(-1)
    expect(t.written.indexOf("cneShell")).toBeLessThan(t.written.indexOf('PLAYER = "6"'))
    const s = t.runWritten()
    expect(s).toMatchObject({ app: "3.3.0", player: "6", skipped: null })
  })

  it("drops a saved player from before the shell, which would never update, and runs the packaged one", () => {
    const t = tv(new Map([[SHELL_KEYS.good, "5"], [SHELL_KEYS.goodHtml, prePlayer("5")]]))
    t.boot()
    expect(t.written).toContain('PLAYER = "6"')
    expect(t.storage.has(SHELL_KEYS.goodHtml)).toBe(false)
  })

  it("runs the packaged player when it is newer than the saved one, and the saved one when it is newer", () => {
    const older = tv(new Map([[SHELL_KEYS.good, "6"], [SHELL_KEYS.goodHtml, player("6")]]), { packaged: player("7") })
    older.boot()
    expect(older.written).toContain('PLAYER = "7"')
    const newer = tv(new Map([[SHELL_KEYS.good, "8"], [SHELL_KEYS.goodHtml, player("8")]]), { packaged: player("7") })
    newer.boot()
    expect(newer.written).toContain('PLAYER = "8"')
  })

  it("still starts the saved player when the packaged copy can't be read", () => {
    const t = tv(new Map([[SHELL_KEYS.good, "6"], [SHELL_KEYS.goodHtml, player("6")]]), { packaged: null })
    t.boot()
    expect(t.written).toContain('PLAYER = "6"')
  })

  it("puts the player in only once the shell's page has fully loaded, so it replaces the page", () => {
    const t = tv(new Map([[SHELL_KEYS.good, "6"], [SHELL_KEYS.goodHtml, player("6")]]))
    t.boot("3.3.0", { finishLoading: false })
    expect(t.written).toBe("")
  })

  it("runs the saved good player without asking the network", () => {
    const t = tv(new Map([[SHELL_KEYS.good, "6"], [SHELL_KEYS.goodHtml, player("6")]]))
    t.boot()
    expect(t.requests).toEqual([])
    expect(t.written).toContain('PLAYER = "6"')
  })

  it("downloads a newer player, says so on screen, and restarts into it", () => {
    const t = tv(new Map([[SHELL_KEYS.good, "6"], [SHELL_KEYS.goodHtml, player("6")]]))
    t.boot()
    t.runWritten().update("7")
    expect(t.requests[0].url).toBe(`${BASE}/api/tv/player/7`)
    t.requests[0].respond(200, player("7"))
    expect(t.banners.join()).toContain("Updating the menu")
    expect(t.storage.get(SHELL_KEYS.pending)).toBe("7")
    t.advance(3000)
    expect(t.reload).toHaveBeenCalledTimes(1)
  })

  it("a restart tries the new player once; when it starts, it becomes the good one", () => {
    const t = tv(new Map([[SHELL_KEYS.good, "6"], [SHELL_KEYS.goodHtml, player("6")], [SHELL_KEYS.pending, "7"], [SHELL_KEYS.pendingHtml, player("7")]]))
    t.boot()
    expect(t.written).toContain('PLAYER = "7"')
    expect(t.storage.get(SHELL_KEYS.trying)).toBe("7|1")
    t.runWritten().healthy()
    expect(t.storage.get(SHELL_KEYS.good)).toBe("7")
    expect(t.storage.get(SHELL_KEYS.goodHtml)).toBe(player("7"))
    expect(t.storage.has(SHELL_KEYS.pending)).toBe(false)
    expect(t.storage.has(SHELL_KEYS.trying)).toBe(false)
    expect(t.banners.join()).toContain("Menu updated")
  })

  it("a new player that never says it started is restarted out of, and undone", () => {
    const t = tv(new Map([[SHELL_KEYS.good, "6"], [SHELL_KEYS.goodHtml, player("6")], [SHELL_KEYS.pending, "7"], [SHELL_KEYS.pendingHtml, player("7")]]))
    t.boot()
    t.runWritten()
    t.advance(HEALTH_MS + 1)
    expect(t.reload).toHaveBeenCalled()
    // The restart:
    t.boot()
    expect(t.written).toContain('PLAYER = "6"')
    expect(t.storage.get(SHELL_KEYS.skip)).toBe("7")
    const s = t.runWritten()
    expect(s.skipped).toBe("7")
    expect(t.banners.join()).toContain("didn't start")
    expect(t.banners.join()).toContain("until the next version")
    expect(t.banners.join()).not.toContain("try again")
  })

  it("a trial cut short by a power cut or a closed app is tried again, not skipped; a second cut counts as a failure", () => {
    const t = tv(new Map([[SHELL_KEYS.good, "6"], [SHELL_KEYS.goodHtml, player("6")], [SHELL_KEYS.pending, "7"], [SHELL_KEYS.pendingHtml, player("7")]]))
    t.boot()
    t.boot()
    expect(t.written).toContain('PLAYER = "7"')
    expect(t.storage.has(SHELL_KEYS.skip)).toBe(false)
    t.boot()
    expect(t.written).toContain('PLAYER = "6"')
    expect(t.storage.get(SHELL_KEYS.skip)).toBe("7")
  })

  it("a power cut half way through keeping a new player still starts it, not the packaged copy", () => {
    const t = tv(new Map([[SHELL_KEYS.good, "6"], [SHELL_KEYS.goodHtml, player("7")]]))
    t.boot()
    expect(t.requests).toEqual([])
    expect(t.written).toContain('PLAYER = "7"')
  })

  it("with storage full, a player that started is tried again next start, never skipped", () => {
    const t = tv(new Map([[SHELL_KEYS.good, "6"], [SHELL_KEYS.goodHtml, player("6")], [SHELL_KEYS.pending, "7"], [SHELL_KEYS.pendingHtml, player("7")]]), { full: true })
    t.boot()
    t.runWritten().healthy()
    t.boot()
    expect(t.written).toContain('PLAYER = "7"')
    expect(t.storage.has(SHELL_KEYS.skip)).toBe(false)
  })

  it("Check for changes now on the remote lets a skipped version be tried again", () => {
    const t = tv(new Map([[SHELL_KEYS.good, "6"], [SHELL_KEYS.goodHtml, player("6")], [SHELL_KEYS.skip, "7"]]))
    t.boot()
    const s = t.runWritten()
    s.retry()
    s.update("7")
    expect(t.requests.map((r) => r.url)).toEqual([`${BASE}/api/tv/player/7`])
  })

  it("says the player is missing when the packaged copy can't be read", () => {
    const t = tv(new Map(), { packaged: null })
    t.boot()
    expect(t.bootEl.textContent).toContain("missing")
  })

  it("after a bad download, leaves that version alone for 10 minutes, and shows nothing on screen until a download is in hand", () => {
    const t = tv(new Map([[SHELL_KEYS.good, "6"], [SHELL_KEYS.goodHtml, player("6")]]))
    t.boot()
    const s = t.runWritten()
    s.update("7")
    expect(t.banners).toEqual([])
    t.requests[0].respond(500)
    s.update("7")
    expect(t.requests).toHaveLength(1)
    t.advance(10 * 60_000 + 1)
    s.update("7")
    expect(t.requests).toHaveLength(2)
    t.requests[1].respond(200, player("7"))
    expect(t.banners.join()).toContain("Updating the menu")
  })

  it("starts with no network straight after an update, and keeps it", () => {
    const t = tv(new Map([[SHELL_KEYS.good, "6"], [SHELL_KEYS.goodHtml, player("6")], [SHELL_KEYS.pending, "7"], [SHELL_KEYS.pendingHtml, player("7")]]))
    t.boot()
    expect(t.requests).toEqual([])
    t.runWritten().healthy()
    expect(t.storage.get(SHELL_KEYS.good)).toBe("7")
  })

  it("refuses a download that is another version or cut short, and stays put", () => {
    const t = tv(new Map([[SHELL_KEYS.good, "6"], [SHELL_KEYS.goodHtml, player("6")]]))
    t.boot()
    const s = t.runWritten()
    const wait = () => t.advance(10 * 60_000 + 1)
    s.update("7")
    t.requests[0].respond(200, player("6"))
    expect(t.storage.has(SHELL_KEYS.pending)).toBe(false)
    wait()
    s.update("7")
    t.requests[1].respond(200, player("7").slice(0, 60))
    expect(t.storage.has(SHELL_KEYS.pending)).toBe(false)
    wait()
    s.update("7")
    t.requests[2].respond(404)
    t.advance(10_000)
    expect(t.reload).not.toHaveBeenCalled()
  })

  it("refuses a player pointed at another dashboard, which could never check in or hear of a fix", () => {
    const t = tv(new Map([[SHELL_KEYS.good, "6"], [SHELL_KEYS.goodHtml, player("6")]]))
    t.boot()
    t.runWritten().update("7")
    t.requests[0].respond(200, player("7").replace(`var BASE = "${BASE}"`, 'var BASE = "http://0.0.0.0:3000"'))
    expect(t.storage.has(SHELL_KEYS.pending)).toBe(false)
    t.advance(10_000)
    expect(t.reload).not.toHaveBeenCalled()
  })

  it("leaves a version that didn't start alone until another is released, then takes that one", () => {
    const t = tv(new Map([[SHELL_KEYS.good, "6"], [SHELL_KEYS.goodHtml, player("6")], [SHELL_KEYS.skip, "7"]]))
    t.boot()
    const s = t.runWritten()
    expect(s.skipped).toBe("7")
    s.update("7")
    t.advance(24 * 60 * 60_000)
    s.update("7")
    expect(t.requests).toEqual([])
    s.update("8")
    expect(t.requests.map((r) => r.url)).toEqual([`${BASE}/api/tv/player/8`])
  })

  it("gives a new player 30 seconds to say it started", () => {
    expect(HEALTH_MS).toBe(30_000)
  })

  it("asks for nothing when told to update to what it runs", () => {
    const t = tv(new Map([[SHELL_KEYS.good, "6"], [SHELL_KEYS.goodHtml, player("6")]]))
    t.boot()
    t.runWritten().update("6")
    expect(t.requests).toEqual([])
  })

  it("is plain ES5 an old Samsung engine can run", () => {
    const html = shellHtml({ base: DASHBOARD_ORIGIN, app: "3.3.0" })
    for (const m of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
      expect(() => parse(m[1], { ecmaVersion: 5 })).not.toThrow()
      expect(m[1]).not.toMatch(/\bfetch\(|\?\.|\?\?|=>|\blet\b|\bconst\b|`/)
    }
  })

  it("the Samsung app is the current shell, and carries the current player", () => {
    const read = (f: string) => readFileSync(join(process.cwd(), "tizen-app", f), "utf8")
    const version = /\sversion="([\d.]+)"\s+viewmodes/.exec(read("config.xml"))![1]
    expect(version).toBe("3.3.0")
    // If either fails: npx tsx scripts/tizen-player.ts
    expect(read("index.html")).toBe(shellHtml({ base: DASHBOARD_ORIGIN, app: version }))
    expect(read("player.html")).toBe(playerHtml({ base: DASHBOARD_ORIGIN, app: true }))
    expect(read("build.sh")).toMatch(/cp config\.xml index\.html player\.html icon\.png/)
  })
})
