// scripts/sync-otter-orders.ts
// Scheduled Otter order-header + order-detail sync used by GitHub Actions.

import "../src/lib/usage/script-meter-register" // usage counts; keep first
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
    if (!process.env[key]) process.env[key] = val
  }
}
loadEnvLocal()

function parseArg(name: string): string | null {
  const prefix = `--${name}=`
  const arg = process.argv.find((a) => a.startsWith(prefix))
  return arg ? arg.slice(prefix.length) : null
}

/** Long enough for the weekly late-fee run (45 days). The sync asks Otter one day at a time. */
const MAX_DAYS = 60

async function main() {
  const rawDays = parseArg("days") ?? process.argv[2] ?? "3"
  const days = Number(rawDays)
  if (!Number.isFinite(days) || days < 1 || days > MAX_DAYS) {
    console.error(`Usage: npx tsx scripts/sync-otter-orders.ts --days=<1-${MAX_DAYS}>`)
    process.exit(1)
  }

  console.log(`[otter.orders.sync] starting ${days}-day window at ${new Date().toISOString()}`)
  console.log(
    `[otter.orders.sync] auth: ${process.env.OTTER_JWT ? "OTTER_JWT present" : "no OTTER_JWT"}; ` +
      `${process.env.OTTER_EMAIL && process.env.OTTER_PASSWORD ? "login fallback available" : "login fallback unavailable"}`,
  )

  const { runOrdersSync, bumpAfterCommit } = await import("../src/lib/otter-orders-sync")
  const { prisma } = await import("../src/lib/prisma")
  const { warnIfNoRedis } = await import("../src/lib/cache/redis")
  warnIfNoRedis("sync-otter-orders")

  try {
    const started = Date.now()
    // --skip-if-recent: the workflow passes it on a run with no explicit
    // `days` input, i.e. the ticker's dispatch or the backup schedule. If one
    // of them already succeeded in the last 20 minutes this run prints
    // `{"skipped":"recent-success",...}` and writes nothing. A backfill with
    // an explicit window never passes it.
    //
    // `bumpAfterCommit`: the order details are written in transactions whose
    // hook bump lands before COMMIT, and a script has no `after()` to bump
    // again; so the generation moves once more after the run, when at least
    // one detail transaction committed (or the run threw part-way).
    const result = await bumpAfterCommit(
      "otter.orders.sync",
      () =>
        runOrdersSync(days, undefined, {
          triggeredBy: "github-actions",
          metadata: { source: "scripts/sync-otter-orders.ts" },
          skipIfRecentSuccess: process.argv.includes("--skip-if-recent"),
        }),
      (r) => "detailsFetched" in r && r.detailsFetched > 0,
    )
    console.log(JSON.stringify(result, null, 2))
    console.log(`[otter.orders.sync] completed in ${((Date.now() - started) / 1000).toFixed(1)}s`)

    // Keep the order reads index-only (see src/lib/order-tables-vacuum.ts).
    // Only after a run that wrote rows: a skipped or empty run changed nothing.
    if (!("skipped" in result) && result.ordersCreated + result.ordersUpdated + result.detailsFetched > 0) {
      const { vacuumOrderTables } = await import("../src/lib/order-tables-vacuum")
      await vacuumOrderTables(prisma)
    }
  } finally {
    await prisma.$disconnect()
  }
}

main().catch((err) => {
  console.error("[otter.orders.sync] failed:", err)
  process.exit(1)
})
