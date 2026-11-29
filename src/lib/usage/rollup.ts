/**
 * The two halves of draining `usage:pending` into `UsageHour`: reading what
 * the instances flushed, and adding it to the table. `scripts/cron/usage-rollup.ts`
 * is the only caller that writes; the Usage page uses `parsePending` to add
 * the counts still waiting in Redis to today's figures.
 */
import { USAGE_SOURCES } from "./source"
import type { MeterSource, PendingRow } from "./meter"

const SOURCES = new Set<string>([...USAGE_SOURCES, "all"])
const MAX_METRIC = 80
const HOUR_MS = 3_600_000

function readRow(row: unknown): PendingRow | null {
  if (!Array.isArray(row) || row.length !== 4) return null
  const [hour, source, metric, value] = row
  if (typeof hour !== "string" || typeof source !== "string" || typeof metric !== "string") return null
  const at = Date.parse(hour)
  if (!Number.isFinite(at) || at % HOUR_MS !== 0) return null
  if (!SOURCES.has(source)) return null
  if (metric.length === 0 || metric.length > MAX_METRIC) return null
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null
  return [new Date(at).toISOString(), source as MeterSource, metric, value]
}

/**
 * Entries are what the instances pushed: a JSON string each, or the object
 * itself where the Redis client has already parsed it. Anything unreadable is
 * skipped and counted, never thrown: one bad entry must not block the rest.
 */
export function parsePending(entries: unknown[]): { rows: PendingRow[]; skipped: number } {
  const sums = new Map<string, PendingRow>()
  let skipped = 0
  for (const entry of entries) {
    let payload: unknown = entry
    if (typeof entry === "string") {
      try {
        payload = JSON.parse(entry)
      } catch {
        skipped++
        continue
      }
    }
    const p = payload as { v?: unknown; rows?: unknown } | null
    if (!p || typeof p !== "object" || p.v !== 1 || !Array.isArray(p.rows)) {
      skipped++
      continue
    }
    for (const raw of p.rows) {
      const row = readRow(raw)
      if (!row) {
        skipped++
        continue
      }
      const key = `${row[0]}|${row[1]}|${row[2]}`
      const have = sums.get(key)
      if (have) have[3] += row[3]
      else sums.set(key, row)
    }
  }
  return { rows: [...sums.values()], skipped }
}

type RawClient = {
  $executeRaw: (query: TemplateStringsArray, ...values: unknown[]) => Promise<number>
}

/** Adds the rows to `UsageHour` with one statement. Returns rows written. */
export async function applyPending(db: RawClient, rows: PendingRow[]): Promise<number> {
  if (rows.length === 0) return 0
  const hours = rows.map((r) => r[0])
  const sources = rows.map((r) => r[1])
  const metrics = rows.map((r) => r[2])
  const values = rows.map((r) => r[3])
  return db.$executeRaw`
    INSERT INTO "UsageHour" ("hour", "source", "metric", "value")
    SELECT h::timestamp, s, m, v
    FROM unnest(${hours}::text[], ${sources}::text[], ${metrics}::text[], ${values}::float8[]) AS t(h, s, m, v)
    ON CONFLICT ("hour", "source", "metric")
    DO UPDATE SET "value" = "UsageHour"."value" + EXCLUDED."value"
  `
}
