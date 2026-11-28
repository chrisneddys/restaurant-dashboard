/**
 * Every limit the app is held to, in one list. The only place a limit is
 * written: the Usage page, `redis-stats.ts` and `db-stats.ts` read from here.
 *
 * `basis` says how far to trust the number:
 *   - "plan":  the service's published figure for the plan we are on.
 *   - "ours":  no cap from the service; a line we chose to be warned at.
 *   - "guess": not confirmed. The page shows it as "to confirm".
 *
 * Checked 2026-11-27/28. Neon Launch is pay as you go with no cap, so its
 * three lines are budgets, and they are guesses until the owner sets them.
 */
export type LimitPeriod = "day" | "month" | "total"
export type LimitBasis = "plan" | "ours" | "guess"

export type Limit = {
  service: string
  metric: string
  label: string
  limit: number
  unit: "count" | "bytes" | "seconds"
  period: LimitPeriod
  plan: string
  basis: LimitBasis
}

const GB = 1024 ** 3
const MB = 1024 ** 2
const HOUR = 3600

export const LIMITS: readonly Limit[] = [
  // Vercel Hobby. Vercel does not report usage by API on this plan, so the
  // figures set against these are the app's own counts.
  { service: "vercel", metric: "cpuSeconds", label: "Function CPU time", limit: 4 * HOUR, unit: "seconds", period: "month", plan: "Hobby", basis: "plan" },
  { service: "vercel", metric: "calls", label: "Function calls", limit: 1_000_000, unit: "count", period: "month", plan: "Hobby", basis: "guess" },

  // Neon Launch: no cap, billed by use.
  { service: "neon", metric: "computeSeconds", label: "Database compute", limit: 100 * HOUR, unit: "seconds", period: "month", plan: "Launch", basis: "guess" },
  { service: "neon", metric: "storageBytes", label: "Database size", limit: 10 * GB, unit: "bytes", period: "total", plan: "Launch", basis: "guess" },
  { service: "neon", metric: "transferBytes", label: "Database data transfer", limit: 100 * GB, unit: "bytes", period: "month", plan: "Launch", basis: "guess" },

  // Upstash Redis, free. Read from the database's own settings 2026-11-28.
  { service: "upstash", metric: "commands", label: "Redis commands", limit: 500_000, unit: "count", period: "month", plan: "Free", basis: "plan" },
  { service: "upstash", metric: "storageBytes", label: "Redis size", limit: 256 * MB, unit: "bytes", period: "total", plan: "Free", basis: "plan" },

  // Resend, free.
  { service: "resend", metric: "sent", label: "Emails today", limit: 100, unit: "count", period: "day", plan: "Free", basis: "plan" },
  { service: "resend", metric: "sent", label: "Emails this month", limit: 3_000, unit: "count", period: "month", plan: "Free", basis: "plan" },

  // Cloudflare R2. The free allowance; whether the account pays for R2 could
  // not be read (billing is not open to the API token).
  { service: "r2", metric: "storedBytes", label: "File storage", limit: 10 * GB, unit: "bytes", period: "total", plan: "Free allowance", basis: "guess" },
  { service: "r2", metric: "writes", label: "File writes", limit: 1_000_000, unit: "count", period: "month", plan: "Free allowance", basis: "guess" },
  { service: "r2", metric: "reads", label: "File reads", limit: 10_000_000, unit: "count", period: "month", plan: "Free allowance", basis: "guess" },

  // Pusher. Plan not confirmed; these are the Sandbox figures.
  { service: "pusher", metric: "connections", label: "TVs connected at once", limit: 100, unit: "count", period: "total", plan: "Sandbox", basis: "guess" },
  { service: "pusher", metric: "messages", label: "Messages to TVs", limit: 200_000, unit: "count", period: "day", plan: "Sandbox", basis: "guess" },
]

export function limitFor(service: string, metric: string, period?: LimitPeriod): Limit | null {
  return (
    LIMITS.find(
      (l) => l.service === service && l.metric === metric && (period === undefined || l.period === period),
    ) ?? null
  )
}

export type LimitStatus = "ok" | "watch" | "act"
export const WATCH_AT = 0.7
export const ACT_AT = 0.9
export const KEY_WATCH_DAYS = 60

export function statusOf(used: number, limit: number): LimitStatus {
  if (!(limit > 0) || !Number.isFinite(used)) return "ok"
  const share = used / limit
  return share >= ACT_AT ? "act" : share >= WATCH_AT ? "watch" : "ok"
}

/** A key that ends: watch 60 days ahead, act once it has ended. */
export function keyStatus(endsAt: Date | null, now: Date): LimitStatus {
  if (!endsAt) return "ok"
  const days = (endsAt.getTime() - now.getTime()) / 86_400_000
  return days < 0 ? "act" : days <= KEY_WATCH_DAYS ? "watch" : "ok"
}
