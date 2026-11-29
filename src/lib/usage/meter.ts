/**
 * Usage counts, held in memory per server instance.
 *
 * Nothing here talks to Redis or the database: `count()` is a map write, so it
 * is safe on every request. `flush.ts` empties the map at most once every five
 * minutes. Design: docs/superpowers/specs/2026-11-27-usage-monitoring-design.md.
 *
 * Nothing exported from this file may throw. A failure in counting must never
 * fail or slow a request.
 */
import { randomBytes } from "node:crypto"
import { trace } from "@opentelemetry/api"
import type { UsageSource } from "./source"

/** `all` is for a figure that belongs to the instance, not a request (CPU). */
export type MeterSource = UsageSource | "all"

/** `hour` is an ISO time at the start of a UTC hour. */
export type PendingRow = [hour: string, source: MeterSource, metric: string, value: number]
export type FlushPayload = { v: 1; instance: string; rows: PendingRow[] }

const HOUR_MS = 3_600_000
const MAX_KEYS = 2_000
const MAX_TRACES = 5_000

/**
 * The state lives on `globalThis`, not in module variables. Turbopack compiles
 * this file once per layer (instrumentation, route handlers, server
 * components), so one server process holds several copies of the module. With
 * module variables the tracer wrote to one copy and the Prisma and Redis
 * counters to another that nothing ever flushed. `Symbol.for` is how
 * `@opentelemetry/api` shares its own globals across the same layers.
 */
type MeterState = {
  instance: string
  counts: Map<string, number>
  oldest: number
  lastCpu: NodeJS.CpuUsage
  traces: Map<string, UsageSource>
  /** Finished requests, oldest first, with when each ended. */
  ended: Map<string, number>
  defaultSource: UsageSource
}
const KEY = Symbol.for("chrisneddys.usage.meter")
const holder = globalThis as unknown as Record<symbol, MeterState | undefined>
const state: MeterState = (holder[KEY] ??= {
  instance: randomBytes(4).toString("hex"),
  counts: new Map(),
  oldest: 0,
  lastCpu: process.cpuUsage(),
  traces: new Map(),
  ended: new Map(),
  defaultSource: "other",
})
state.ended ??= new Map()
const KEEP_ENDED_MS = 60_000

export function count(source: MeterSource, metric: string, value = 1, at?: Date): void {
  try {
    if (!Number.isFinite(value) || value <= 0) return
    if (process.env.USAGE_METER === "0") return
    const { counts } = state
    const hour = Math.floor((at ? at.getTime() : Date.now()) / HOUR_MS) * HOUR_MS
    let key = `${hour}|${source}|${metric}`
    // A guard against a metric name that grows without bound (a host, an id).
    if (!counts.has(key) && counts.size >= MAX_KEYS) key = `${hour}|other|${metric}`
    // A hard stop a little past the cap, for a process that never flushes.
    if (!counts.has(key) && counts.size >= MAX_KEYS + 200) return
    counts.set(key, (counts.get(key) ?? 0) + value)
    if (state.oldest === 0) state.oldest = Date.now()
  } catch {
    // Never throws.
  }
}

export function bindTrace(traceId: string, source: UsageSource, now = Date.now()): void {
  const { traces } = state
  // Forget requests that ended over a minute ago. Oldest first, so this stops
  // at the first one still inside the minute.
  for (const [id, endedAt] of state.ended) {
    if (now - endedAt < KEEP_ENDED_MS) break
    state.ended.delete(id)
    traces.delete(id)
  }
  if (traces.size >= MAX_TRACES) {
    // A request whose span never ended. Maps iterate oldest first.
    const first = traces.keys().next()
    if (!first.done) {
      traces.delete(first.value)
      state.ended.delete(first.value)
    }
  }
  traces.set(traceId, source)
}

/**
 * The request has answered. Its source is kept for another minute, because
 * work it left for after the response (`after()`, e.g. a TV check-in telling
 * Pusher) still runs in its trace and belongs to it, not to "other".
 */
export function endTrace(traceId: string, now = Date.now()): void {
  if (state.traces.has(traceId)) state.ended.set(traceId, now)
}

export function unbindTrace(traceId: string): void {
  state.ended.delete(traceId)
  state.traces.delete(traceId)
}

export function sourceOfTrace(traceId: string): UsageSource | undefined {
  return state.traces.get(traceId)
}

/** For a process that is one source throughout: a script is `sync`. */
export function setDefaultSource(source: UsageSource): void {
  state.defaultSource = source
}

/** The source of the request this code is running in, else the default. */
export function currentSource(): UsageSource {
  try {
    const traceId = trace.getActiveSpan()?.spanContext().traceId
    return (traceId && state.traces.get(traceId)) || state.defaultSource
  } catch {
    return state.defaultSource
  }
}

/** How long the oldest unflushed count has waited. 0 when there is none. */
export function oldestAgeMs(now = Date.now()): number {
  return state.oldest === 0 ? 0 : Math.max(0, now - state.oldest)
}

/**
 * Empties the map. Adds the CPU this process used since the last take, as one
 * row under `all`: Vercel does not report Active CPU on this plan, so this is
 * the app's own measure of it. A script passes `cpu: false`: its CPU is
 * GitHub's, not Vercel's, and must not be set against Vercel's allowance.
 */
export function takePending(opts: { cpu?: boolean } = {}): FlushPayload | null {
  try {
    if (state.counts.size === 0) return null
    const taken = state.counts
    state.counts = new Map()
    state.oldest = 0
    const rows: PendingRow[] = []
    for (const [key, value] of taken) {
      const [hour, source, ...metric] = key.split("|")
      rows.push([new Date(Number(hour)).toISOString(), source as MeterSource, metric.join("|"), value])
    }
    const cpu = process.cpuUsage()
    const cpuMs = (cpu.user - state.lastCpu.user + cpu.system - state.lastCpu.system) / 1000
    state.lastCpu = cpu
    if (opts.cpu !== false) {
      const nowHour = new Date(Math.floor(Date.now() / HOUR_MS) * HOUR_MS).toISOString()
      rows.push([nowHour, "all", "cpuMs", Math.max(0, Math.round(cpuMs * 10) / 10)])
    }
    return { v: 1, instance: state.instance, rows }
  } catch {
    return null
  }
}

export function resetMeterForTest(): void {
  state.counts = new Map()
  state.oldest = 0
  state.lastCpu = process.cpuUsage()
  state.traces.clear()
  state.ended.clear()
  state.defaultSource = "other"
}
