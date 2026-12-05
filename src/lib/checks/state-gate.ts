import { getRedis, redisWithin } from "@/lib/cache/redis"
import { logger } from "@/lib/logger"
import { addDays, CHECK_KINDS, laInstant, todayLA, windowBounds, type CheckKindName, type CheckWindow } from "./time"

/**
 * Lets the crew page's refresh answer "unchanged" from Redis alone, so a phone
 * can ask every few seconds without waking the database (every wake keeps the
 * Neon compute up, and billed, for at least 5 minutes).
 *
 * Two keys:
 *   - `checks:gen`, a counter every write to a check bumps (`bumpChecksGen`):
 *     the owner's checks actions, crew ticks, PINs and submits, auto-close
 *     and check setup. Any store's write bumps it; at three stores a spare
 *     database read now and then is cheaper than a key per store.
 *   - `checks:state:<code>`, what the last database read found for one crew
 *     link: the view's version, the counter as it stood before that read, and
 *     the moment the clock half of the version next moves (a window opening,
 *     Submit unlocking, due, closing, the day rolling over).
 *
 * The refresh trusts the saved state only when the phone holds that version,
 * the counter has not moved, and that moment is still ahead. A write the
 * counter misses (a store renamed in settings) still shows within
 * `MAX_TRUST_MS`, as it did when phones asked the database every 5 minutes.
 *
 * Without Redis, or when it fails, every refresh reads the database as before.
 */
const GEN_KEY = "checks:gen"
const stateKey = (code: string) => `checks:state:${code}`
export const MAX_TRUST_MS = 5 * 60_000

type Saved = { v: string; g: number; u: number }

function warn(what: string, err: unknown) {
  logger.warn(`[checks.gate] ${what}`, { message: err instanceof Error ? err.message : String(err) })
}

/** Something on a check changed: every phone's next refresh reads the database. Never throws. */
export async function bumpChecksGen(): Promise<void> {
  const redis = getRedis()
  if (!redis) return
  try {
    await redisWithin(redis.incr(GEN_KEY))
  } catch (err) {
    warn("bump failed", err)
  }
}

/** The counter now, for watchers of "anything changed" (the owner's Today page). Null without Redis. */
export async function checksGen(): Promise<number | null> {
  const redis = getRedis()
  if (!redis) return null
  try {
    return Number((await redisWithin(redis.get<number | string>(GEN_KEY))) ?? 0)
  } catch (err) {
    warn("read failed", err)
    return null
  }
}

export type GateRead = { unchanged: boolean; gen: number | null }

/**
 * One Redis command: is the phone's version (`seen`) still current for `code`
 * at `now`? `gen` is the counter as read, to hand back to `saveGate` after a
 * database read (null when Redis is missing or failed: then nothing is saved).
 */
export async function readGate(code: string, seen: string | null, now: Date): Promise<GateRead> {
  const redis = getRedis()
  if (!redis) return { unchanged: false, gen: null }
  try {
    const [rawGen, saved] = await redisWithin(redis.mget<[number | string | null, Saved | null]>(GEN_KEY, stateKey(code)))
    const gen = Number(rawGen ?? 0)
    const unchanged =
      !!seen && !!saved && saved.v === seen && saved.g === gen && now.getTime() < saved.u
    return { unchanged, gen }
  } catch (err) {
    warn("read failed", err)
    return { unchanged: false, gen: null }
  }
}

/** Saves what a database read found, trusted until `until`. Never throws. */
export async function saveGate(code: string, version: string, gen: number | null, until: Date, now: Date): Promise<void> {
  if (gen === null) return
  const redis = getRedis()
  if (!redis) return
  const u = until.getTime()
  if (u <= now.getTime()) return
  try {
    await redisWithin(redis.set(stateKey(code), { v: version, g: gen, u } satisfies Saved, { pxat: u }))
  } catch (err) {
    warn("write failed", err)
  }
}

type GateTemplate = Omit<CheckWindow, "dueByWeekday"> & { kind: CheckKindName; dueByWeekday: number[] | null }

/**
 * The next moment the clock half of the check-state version can move: the
 * next window boundary for yesterday or today, or the day rolling over,
 * capped at `MAX_TRUST_MS` from `now`. Mirrors `clockKey` in version.ts.
 */
export function stableUntil(templates: GateTemplate[], now: Date): Date {
  const t = now.getTime()
  let next = t + MAX_TRUST_MS
  const today = todayLA(now)
  const consider = (d: Date) => {
    const ms = d.getTime()
    if (ms > t && ms < next) next = ms
  }
  consider(laInstant(addDays(today, 1), 0))
  for (const kind of CHECK_KINDS) {
    const tpl = templates.find((x) => x.kind === kind)
    if (!tpl) continue
    const w: CheckWindow = { ...tpl, dueByWeekday: tpl.dueByWeekday ?? [] }
    for (const day of [addDays(today, -1), today]) {
      const b = windowBounds(day, w)
      // windowPhase treats due and closes as inclusive: the phase moves just after them.
      for (const d of [b.opens, b.submitFrom, new Date(b.due.getTime() + 1), new Date(b.closes.getTime() + 1)]) consider(d)
    }
  }
  return new Date(next)
}
