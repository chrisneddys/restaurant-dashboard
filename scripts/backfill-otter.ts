// scripts/backfill-otter.ts
// Backfill Otter metrics into the database, store-by-store, chunk-by-chunk.
//
// All sync logic lives in src/lib/otter-metrics-sync.ts; this script just
// drives the runner across a wider window than the API route does (default
// 365 days), in 30-day chunks per (store, chunk) to stay well under Otter's
// per-query row limits.
//
// Usage:
//   npx tsx scripts/backfill-otter.ts                       # 365 days, all active stores
//   npx tsx scripts/backfill-otter.ts 90                    # 90 days
//   npx tsx scripts/backfill-otter.ts 3 --daily-only        # daily-summary only
//   npx tsx scripts/backfill-otter.ts 3 --store-id=<cuid>   # one store only
//
// Each (store, chunk) call records its own JobRun row via the runner's
// withJobRun wrapping, so the GitHub Actions workflow gets per-store telemetry.

import "../src/lib/usage/script-meter-register" // usage counts; keep first
import fs from "fs"
import path from "path"
import { fileURLToPath } from "url"

// --- Load .env.local BEFORE dynamic imports that read process.env ---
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

const CHUNK_DAYS = 30
const INTER_CHUNK_DELAY_MS = 2000

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

const startTime = Date.now()
function elapsed(): string {
  const s = Math.floor((Date.now() - startTime) / 1000)
  const m = Math.floor(s / 60)
  const sec = s % 60
  return `${m}m${String(sec).padStart(2, "0")}s`
}

export function parseArgs(): {
  days: number
  dailyOnly: boolean
  storeIdFilter: string | null
  includeRatings: boolean
} {
  const positional = process.argv.slice(2).filter((a) => !a.startsWith("-"))
  const days = parseInt(positional[0] || "365", 10)
  if (isNaN(days) || days < 1) {
    console.error(
      "Usage: npx tsx scripts/backfill-otter.ts [days] [--daily-only] [--store-id=<id>]",
    )
    process.exit(1)
  }
  const dailyOnly = process.argv.includes("--daily-only")
  // Ratings were only ever fetched by the manual sync button, so the scheduled
  // job never refreshed them — OtterRating's newest row was three months stale
  // while the dashboard's reviews section had nothing recent to show. They are
  // cheap relative to the metrics phases and now sync on the schedule too;
  // pass --no-ratings to skip them for a fast metrics-only backfill.
  const includeRatings = !process.argv.includes("--no-ratings") && !dailyOnly
  const storeIdArg = process.argv.find((a) => a.startsWith("--store-id="))
  const storeIdFilter = storeIdArg ? storeIdArg.slice("--store-id=".length) : null
  return { days, dailyOnly, storeIdFilter, includeRatings }
}

export type StoreOutcome = {
  name: string
  daily: number
  chunkFailures: number
  /** What a chunk that did not throw still could not fetch or save (`result.problems`). */
  problems?: string[]
}

/**
 * Ratings never decide whether a sync worked: they are a side read, off on the
 * scheduled runs, and no sales figure uses them. Their problems stay on the
 * JobRun, which reads "Partly worked".
 */
export function blockingProblems(problems: readonly string[]): string[] {
  return problems.filter((p) => !p.startsWith("ratings"))
}

/**
 * Decide whether a backfill run should exit 0. A chunk that throws is caught
 * per-store so one bad store can't block the rest — but the run as a whole is
 * still a failure, and must say so through its exit code. Returning 0 here was
 * what let `includeRatings is not defined` kill every scheduled sync for 24h
 * while the workflow stayed green and no incident issue opened.
 *
 * A chunk that did not throw but says it could not fetch or save something
 * (a menu day that failed, an answer cut at its row cap, rows the database
 * refused) is a failure too (#454): it used to exit 0, so nothing retried it
 * and the recovery step closed any open incident.
 *
 * Deliberately NOT a failure: a store that wrote 0 rows without throwing.
 * This script cannot tell an outage from a store that legitimately has no
 * sales — Glendale and Van Nuys are pre-opening and return 0 every run, so
 * failing on that fired an incident on both of them on the first run and
 * burned the retry budget on a condition no retry can fix. Whether the data
 * as a whole went stale is a question with enough context to answer, and
 * JOB_DATA_OWNERSHIP in lib/monitoring/staleness.ts answers it against
 * OtterDailySummary directly.
 */
export function summarizeBackfill(outcomes: StoreOutcome[]): {
  ok: boolean
  problems: string[]
} {
  const problems = outcomes.flatMap((o) => [
    ...(o.chunkFailures > 0 ? [`${o.name}: ${o.chunkFailures} chunk(s) failed`] : []),
    ...blockingProblems(o.problems ?? []).map((p) => `${o.name}: ${p}`),
  ])
  return { ok: problems.length === 0, problems }
}

async function main() {
  const { prisma } = await import("../src/lib/prisma")
  const { runMetricsSyncForStore } = await import("../src/lib/otter-metrics-sync")
  const { withPrismaRetry } = await import("../src/lib/prisma-retry")
  const { shouldSyncStore } = await import("../src/lib/store-lifecycle")
  const { warnIfNoRedis } = await import("../src/lib/cache/redis")
  warnIfNoRedis("backfill-otter")

  const { days, dailyOnly, storeIdFilter, includeRatings } = parseArgs()

  const usingEnvJwt = !!process.env.OTTER_JWT
  console.log(
    `\nOtter Backfill — ${days} days${dailyOnly ? " (daily-only)" : ""}${storeIdFilter ? ` (store=${storeIdFilter})` : ""}`,
  )
  console.log(
    `[otter] ${usingEnvJwt ? "using OTTER_JWT env (cached)" : "no OTTER_JWT env — will perform login per-process"}\n`,
  )

  // Fetch active Otter stores, optionally filtered to one internal store.
  // First DB call of the run — retry Neon cold-start ETIMEDOUTs (incident #41).
  const otterStores = await withPrismaRetry(
    () =>
      prisma.otterStore.findMany({
        include: {
          store: { select: { id: true, name: true, isActive: true, lifecycleStage: true } },
        },
      }),
    { label: "backfill-otter:otterStore.findMany" },
  )
  const activeStores = otterStores.filter(
    (os) =>
      shouldSyncStore(os.store) && (storeIdFilter == null || os.storeId === storeIdFilter),
  )

  if (activeStores.length === 0) {
    if (storeIdFilter) {
      // Two very different situations, and conflating them turned a deliberate
      // skip into a red workflow: a storeId that matches nothing is a stale or
      // mistyped shard and must fail loudly, while a storeId that matches a
      // store we chose not to sync (inactive, or pre_open and therefore
      // holding no upstream data) is the intended outcome and exits clean.
      const known = otterStores.find((os) => os.storeId === storeIdFilter)
      if (!known) {
        console.error(`No Otter store mapping for storeId=${storeIdFilter}. Exiting.`)
        process.exit(1)
      }
      console.log(
        `${known.store.name} is ${known.store.isActive ? `${known.store.lifecycleStage} (never traded)` : "inactive"} — nothing to sync. Skipping.`,
      )
      await prisma.$disconnect()
      return
    }
    console.log("No active Otter stores found. Exiting.")
    await prisma.$disconnect()
    return
  }

  // Group Otter UUIDs by internal storeId (multiple UUIDs may map to one store).
  const storeGroups = new Map<string, { uuids: string[]; name: string }>()
  for (const os of activeStores) {
    const entry = storeGroups.get(os.storeId) ?? { uuids: [], name: os.store.name }
    entry.uuids.push(os.otterStoreId)
    storeGroups.set(os.storeId, entry)
  }

  console.log(
    `Stores: ${[...storeGroups.values()].map((s) => s.name).join(", ")} (${storeGroups.size} internal, ${activeStores.length} Otter UUIDs)\n`,
  )

  type ChunkTotals = {
    daily: number
    dailyFailed: number
    categories: number
    categoriesFailed: number
    items: number
    itemsFailed: number
    modifiers: number
    modifiersFailed: number
    chunkFailures: number
    problems: string[]
  }
  const totalsByStore = new Map<string, ChunkTotals>()
  for (const sid of storeGroups.keys()) {
    totalsByStore.set(sid, {
      daily: 0,
      dailyFailed: 0,
      categories: 0,
      categoriesFailed: 0,
      items: 0,
      itemsFailed: 0,
      modifiers: 0,
      modifiersFailed: 0,
      chunkFailures: 0,
      problems: [],
    })
  }

  const totalChunks = Math.ceil(days / CHUNK_DAYS)

  for (let chunk = 0; chunk < totalChunks; chunk++) {
    const daysBack = days - chunk * CHUNK_DAYS
    const daysBackEnd = Math.max(daysBack - CHUNK_DAYS, 0)

    const endDate = new Date()
    endDate.setUTCDate(endDate.getUTCDate() - daysBackEnd)
    endDate.setUTCHours(23, 59, 59, 999)

    const startDate = new Date()
    startDate.setUTCDate(startDate.getUTCDate() - daysBack)
    startDate.setUTCHours(0, 0, 0, 0)

    console.log(
      `\n[${elapsed()}] Chunk ${chunk + 1}/${totalChunks}: days ${daysBack}-${daysBackEnd} (${startDate.toISOString().slice(0, 10)} → ${endDate.toISOString().slice(0, 10)})`,
    )

    for (const [sid, { uuids, name }] of storeGroups) {
      try {
        const result = await runMetricsSyncForStore(sid, uuids, startDate, endDate, {
          triggeredBy: "internal",
          dailyOnly,
          includeRatings,
          metadata: {
            source: "scripts/backfill-otter.ts",
            chunkIndex: chunk,
            totalChunks,
            daysLookback: days,
          },
        })
        const t = totalsByStore.get(sid)!
        t.daily += result.daily.synced
        t.dailyFailed += result.daily.failed
        t.categories += result.categories.synced
        t.categoriesFailed += result.categories.failed
        t.items += result.items.synced
        t.itemsFailed += result.items.failed
        t.modifiers += result.modifiers.synced
        t.modifiersFailed += result.modifiers.failed
        t.problems.push(...result.problems)
        console.log(
          `  ${name}: daily=${result.daily.synced} cat=${result.categories.synced} items=${result.items.synced} mods=${result.modifiers.synced}` +
            (result.daily.failed +
              result.categories.failed +
              result.items.failed +
              result.modifiers.failed >
            0
              ? ` (failed: d=${result.daily.failed} c=${result.categories.failed} i=${result.items.failed} m=${result.modifiers.failed})`
              : ""),
        )
      } catch (err) {
        console.error(
          `  ${name}: chunk failed — ${err instanceof Error ? err.message : err}`,
        )
        // Continue with next store; one store's failure shouldn't block the
        // rest. The run still exits non-zero below so CI can see it.
        totalsByStore.get(sid)!.chunkFailures++
      }
    }

    if (chunk < totalChunks - 1) {
      console.log(`  [${elapsed()}] Pausing ${INTER_CHUNK_DELAY_MS / 1000}s before next chunk…`)
      await sleep(INTER_CHUNK_DELAY_MS)
    }
  }

  console.log(`\n--- Backfill Complete [${elapsed()}] ---`)
  let grandDaily = 0
  let grandCategories = 0
  let grandItems = 0
  let grandModifiers = 0
  for (const [sid, t] of totalsByStore) {
    const name = storeGroups.get(sid)?.name ?? sid
    console.log(
      `  ${name.padEnd(20)} daily=${t.daily} cat=${t.categories} items=${t.items} mods=${t.modifiers}` +
        (t.dailyFailed + t.categoriesFailed + t.itemsFailed + t.modifiersFailed > 0
          ? ` (failed: d=${t.dailyFailed} c=${t.categoriesFailed} i=${t.itemsFailed} m=${t.modifiersFailed})`
          : ""),
    )
    grandDaily += t.daily
    grandCategories += t.categories
    grandItems += t.items
    grandModifiers += t.modifiers
  }
  console.log(
    `  TOTAL                daily=${grandDaily} cat=${grandCategories} items=${grandItems} mods=${grandModifiers}\n`,
  )

  const verdict = summarizeBackfill(
    [...totalsByStore].map(([sid, t]) => ({
      name: storeGroups.get(sid)?.name ?? sid,
      daily: t.daily,
      chunkFailures: t.chunkFailures,
      problems: t.problems,
    })),
  )

  await prisma.$disconnect()

  if (!verdict.ok) {
    for (const problem of verdict.problems) {
      console.error(`Backfill incomplete — ${problem}`)
    }
    process.exit(1)
  }
}

// Only backfill when invoked as a script. Without this guard, importing the
// module to unit-test parseArgs() would kick off a real sync.
const invokedDirectly =
  !!process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (invokedDirectly) {
  main().catch((err) => {
    console.error("Backfill failed:", err)
    process.exit(1)
  })
}
