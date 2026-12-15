import { beforeEach, describe, expect, it, vi } from "vitest"

const redis = vi.hoisted(() => ({ client: null as null | { rpush: ReturnType<typeof vi.fn> } }))
const waitUntil = vi.hoisted(() => vi.fn())

vi.mock("@/lib/usage/raw-redis", () => ({ rawRedis: () => redis.client }))
vi.mock("@vercel/functions", () => ({ waitUntil }))

import { count, takePending } from "@/lib/usage/meter"
import { resetMeterForTest } from "./reset-meter"
import { FLUSH_AFTER_MS, flushNow, maybeFlush, PENDING_KEY, SHUTDOWN_WAIT_MS } from "@/lib/usage/flush"

describe("flush", () => {
  beforeEach(() => {
    vi.stubEnv("VERCEL_ENV", "production")
    resetMeterForTest()
    waitUntil.mockReset()
    redis.client = { rpush: vi.fn().mockResolvedValue(1) }
  })

  it("uses the agreed key and interval", () => {
    expect(PENDING_KEY).toBe("usage:pending")
    expect(FLUSH_AFTER_MS).toBe(300_000)
  })

  it("sends everything pending as one RPUSH of one JSON string", async () => {
    count("tv", "calls", 2)
    count("phone", "dbQueries", 5)
    await flushNow()
    expect(redis.client!.rpush).toHaveBeenCalledTimes(1)
    const [key, value] = redis.client!.rpush.mock.calls[0]
    expect(key).toBe(PENDING_KEY)
    expect(typeof value).toBe("string")
    const payload = JSON.parse(value)
    expect(payload.v).toBe(1)
    expect(payload.rows.filter((r: unknown[]) => r[2] === "calls")[0].slice(1)).toEqual(["tv", "calls", 2])
  })

  it("counts its own command, for the next flush", async () => {
    count("tv", "calls")
    await flushNow()
    const next = takePending()
    expect(next?.rows.filter((r) => r[2] === "redisCommands").map((r) => [r[1], r[3]])).toEqual([["other", 1]])
  })

  it("sends nothing when nothing is pending", async () => {
    await flushNow()
    expect(redis.client!.rpush).not.toHaveBeenCalled()
  })

  it("resolves without Redis", async () => {
    redis.client = null
    count("tv", "calls")
    await expect(flushNow()).resolves.toBeUndefined()
  })

  it("resolves and drops the counts when Redis fails", async () => {
    redis.client!.rpush.mockRejectedValue(new Error("down"))
    count("tv", "calls")
    await expect(flushNow()).resolves.toBeUndefined()
    expect(takePending()).toBeNull()
  })

  it("gives up on a Redis that never answers", async () => {
    redis.client!.rpush.mockReturnValue(new Promise(() => {}))
    count("tv", "calls")
    const started = Date.now()
    await flushNow()
    expect(Date.now() - started).toBeLessThan(1500)
  })

  it("does not flush before five minutes", () => {
    count("tv", "calls")
    maybeFlush(Date.now() + FLUSH_AFTER_MS - 1000)
    expect(waitUntil).not.toHaveBeenCalled()
  })

  it("flushes once after five minutes, however often it is asked", () => {
    count("tv", "calls")
    const later = Date.now() + FLUSH_AFTER_MS + 1000
    maybeFlush(later)
    maybeFlush(later)
    maybeFlush(later)
    expect(waitUntil).toHaveBeenCalledTimes(1)
  })

  it("sends what is pending when the instance is told to stop", async () => {
    // A fresh copy of the module: it remembers whether it already installed the listener.
    vi.resetModules()
    const { installShutdownFlush } = await import("@/lib/usage/flush")
    const before = process.listeners("SIGTERM")
    installShutdownFlush()
    installShutdownFlush()
    const added = process.listeners("SIGTERM").filter((l) => !before.includes(l))
    expect(added).toHaveLength(1)
    process.off("SIGTERM", added[0])
    count("tv", "calls")
    ;(added[0] as () => void)()
    await vi.waitFor(() => expect(redis.client!.rpush).toHaveBeenCalledTimes(1))
  })

  it("gives up on stopping inside Vercel's 500 ms grace, and never exits the process itself", async () => {
    vi.useFakeTimers()
    try {
      const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never)
      vi.resetModules()
      const { installShutdownFlush } = await import("@/lib/usage/flush")
      const before = process.listeners("SIGTERM")
      installShutdownFlush()
      const added = process.listeners("SIGTERM").filter((l) => !before.includes(l))
      process.off("SIGTERM", added[0])
      redis.client!.rpush.mockReturnValue(new Promise(() => {}))
      count("tv", "calls")
      let settled = false
      void flushNow(SHUTDOWN_WAIT_MS).then(() => (settled = true))
      await vi.advanceTimersByTimeAsync(SHUTDOWN_WAIT_MS + 1)
      expect(settled).toBe(true)
      expect(SHUTDOWN_WAIT_MS).toBeLessThan(500)
      ;(added[0] as () => void)()
      await vi.advanceTimersByTimeAsync(1000)
      expect(exit).not.toHaveBeenCalled()
      exit.mockRestore()
    } finally {
      vi.useRealTimers()
    }
  })

  it("sends nothing from a preview deploy or a developer's machine, and keeps the counts", async () => {
    for (const env of ["preview", "development", ""]) {
      vi.stubEnv("VERCEL_ENV", env)
      count("tv", "calls")
      await flushNow()
      maybeFlush(Date.now() + FLUSH_AFTER_MS + 1000)
    }
    expect(redis.client!.rpush).not.toHaveBeenCalled()
    expect(waitUntil).not.toHaveBeenCalled()
  })

  it("survives waitUntil throwing", () => {
    waitUntil.mockImplementation(() => {
      throw new Error("no request")
    })
    count("tv", "calls")
    expect(() => maybeFlush(Date.now() + FLUSH_AFTER_MS + 1000)).not.toThrow()
  })
})
