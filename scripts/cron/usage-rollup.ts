// scripts/cron/usage-rollup.ts
//
// Usage roll-up. Run with: npx tsx scripts/cron/usage-rollup.ts [--dry-run] [--force]
// A step at the end of otter-hourly-sync.yml runs it every two hours while
// the stores are open: the one regular job that already has the database
// awake, so this adds no wake-up of its own.
//
//   1. Drains `usage:pending` (what each server instance and script flushed)
//      into `UsageHour`.
//   2. Reads each service's own usage total and writes it to `ServiceUsage`.
//
// A run that finds another run finished within the hour exits before opening
// the database (the ticker and the workflow's backup schedule often fire the
// same hour twice).
//
// The list is trimmed only after the write succeeds. A crash between the two
// counts that batch twice on the next run; that is accepted, because the
// other order loses the batch.
//
// --dry-run reads and prints, and writes nothing anywhere. --force skips the
// one-hour lock.

import "../../src/lib/usage/script-meter-register" // usage counts; keep first
import fs from "fs"
import path from "path"

function loadEnvLocal(): void {
  const envPath = path.resolve(process.cwd(), ".env.local")
  if (!fs.existsSync(envPath)) return
  const content = fs.readFileSync(envPath, "utf-8")
  for (const line of content.split("\n")) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith("#")) continue
    const eqIdx = trimmed.indexOf("=")
    if (eqIdx === -1) continue
    const key = trimmed.slice(0, eqIdx).trim()
    const val = trimmed.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, "")
    if (!process.env[key]) {
      process.env[key] = val
    }
  }
}

loadEnvLocal()

const LOCK_KEY = "usage:rollup-lock"
const LOCK_SECONDS = 3600
const BATCH = 1000
const MAX_BATCHES = 10

async function main() {
  const dryRun = process.argv.includes("--dry-run")
  const force = process.argv.includes("--force")

  const { getRedis } = await import("../../src/lib/cache/redis")
  const { PENDING_KEY } = await import("../../src/lib/usage/flush")
  const { parsePending, applyPending } = await import("../../src/lib/usage/rollup")
  const { readAllServices, toServiceUsageRows } = await import("../../src/lib/usage/services")
  const redis = getRedis()

  if (dryRun) {
    const entries = redis ? await redis.lrange(PENDING_KEY, 0, BATCH - 1) : []
    const { rows, skipped } = parsePending(entries)
    const results = await readAllServices()
    console.log(JSON.stringify({ dryRun: true, entries: entries.length, rows: rows.length, skipped, sample: rows.slice(0, 12) }))
    for (const r of results) console.log(JSON.stringify(r))
    // A dry run writes nothing, its own usage counts included.
    const { takePending } = await import("../../src/lib/usage/meter")
    takePending()
    return
  }

  if (redis && !force) {
    const got = await redis.set(LOCK_KEY, new Date().toISOString(), { nx: true, ex: LOCK_SECONDS })
    if (got === null) {
      console.log(JSON.stringify({ skipped: "rolled-up-within-the-hour" }))
      return
    }
  }

  const { prisma } = await import("../../src/lib/prisma")
  const { withJobRun } = await import("../../src/lib/monitoring/job-run")

  await withJobRun("usage.rollup", { triggeredBy: "github-actions" }, async ({ addRows }) => {
    let drained = 0
    let written = 0
    let skipped = 0
    if (redis) {
      for (let batch = 0; batch < MAX_BATCHES; batch++) {
        const entries = await redis.lrange(PENDING_KEY, 0, BATCH - 1)
        if (entries.length === 0) break
        const parsed = parsePending(entries)
        written += await applyPending(prisma, parsed.rows)
        await redis.ltrim(PENDING_KEY, entries.length, -1)
        drained += entries.length
        skipped += parsed.skipped
        if (entries.length < BATCH) break
      }
    }

    const results = await readAllServices()
    const rows = toServiceUsageRows(results)
    if (rows.length > 0) await prisma.serviceUsage.createMany({ data: rows })

    addRows(written + rows.length)
    console.log(
      JSON.stringify({
        drained,
        written,
        skipped,
        services: Object.fromEntries(results.map((r) => [r.service, r.ok ? "read" : (r.note ?? "failed")])),
      }),
    )
    if (skipped > 0) console.warn(`[usage-rollup] skipped ${skipped} unreadable entries or rows`)
  })
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("Usage roll-up failed:", err)
    process.exit(1)
  })
