/**
 * The prefix `cached()` puts on its entry keys, so a deployment that reads a
 * different database cannot save figures where production reads them.
 *
 * Preview deployments and local dev use the same Upstash database as
 * production but their own Postgres. Entry keys carry the account, the range
 * and the closed-range version, none of which says WHICH database the figure
 * came from. On 2026-12-09 a preview of `phone-top-and-tabs` rendered Overview
 * for yesterday against the preview database, which had no rows for that day,
 * and saved the all-zero statement under production's key for six hours
 * (`CLOSED_RANGE_TTL`): every figure block on production read "Nothing in this
 * range" while the data was in the database.
 *
 * Production keeps its keys unchanged (no prefix), so shipping this does not
 * empty production's cache. Every other deployment gets a prefix derived from
 * its database host and name: two environments on the same database still
 * share, two on different databases never do. Tests keep bare keys.
 *
 * Only entry keys are prefixed. Tag sets and closed-range version counters
 * stay shared: a bust or bump from another environment can only cause an
 * extra miss here, never a wrong figure.
 */
export function cacheNamespace(env: Record<string, string | undefined> = process.env): string {
  if (env.VERCEL_ENV === "production" || env.NODE_ENV === "test") return ""
  const url = env.DATABASE_URL
  if (!url) return ""
  let id = url
  try {
    const u = new URL(url)
    id = `${u.hostname}${u.pathname}`
  } catch {
    // Not a URL: the whole string identifies the database.
  }
  return `db-${fnv(id)}:`
}

/** FNV-1a, base 36. Never put the connection string itself in a key. */
function fnv(s: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(36)
}
