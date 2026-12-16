// scripts/sync-harri-hourly.ts
// Cron-driven Harri labor sync. Iterates every active HarriBrand and re-syncs
// the trailing 3 days (covers retroactive punch edits), reaching further back
// (up to 14 days) for a store whose labor fell behind during an outage. Same engine the manual
// route at src/app/api/cron/harri/route.ts uses; lifted to a script so the
// GitHub Actions workflow doesn't depend on a deployed Next.js runtime. Like
// that route, each store's staff schedule (scheduleSyncWindow: a week back,
// a few weeks ahead) is pulled after its labor, best-effort: before 2026-12-14
// (#378) only the crew "Sync from Harri" button pulled schedules, so they went
// stale for weeks.
//
// Usage:
//   pnpm tsx scripts/sync-harri-hourly.ts             # all active brands, last 3 days
//   pnpm tsx scripts/sync-harri-hourly.ts --store=<id>
//   pnpm tsx scripts/sync-harri-hourly.ts --days=7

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

async function main() {
  const onlyStore = parseArg("store")
  const daysArg = parseArg("days")
  const days = Math.max(1, Math.min(14, daysArg ? Number(daysArg) : 3))

  const { prisma } = await import("../src/lib/prisma")
  const { runHarriLaborSync } = await import("../src/lib/harri-labor-sync")
  const { runHarriScheduleSync } = await import("../src/lib/harri-schedule-sync")
  const { scheduleSyncWindow } = await import("../src/lib/harri-schedule")
  const { bustTags, monthTagsForRange } = await import("../src/lib/cache/cached")
  const { laIsoWeeksSpanning, withScopedWrites } = await import("../src/lib/cache/closed-range")
  // Scoped like the API route: afterwards retire the saved figures of the
  // ISO weeks written, not every past figure for every account. The schedule
  // sync replaces whole weeks each run, so unscoped it would bump the global
  // generation on every run.
  const weeks = (from: Date, to: Date) => () => laIsoWeeksSpanning(from.toISOString(), to.toISOString())

  const { businessQueryDate } = await import("../src/lib/counter/business-date")
  const { harriSyncStart } = await import("../src/lib/harri-sync-window")

  // Today's LA business date, in the @db.Date encoding. UTC midnight was
  // already tomorrow from 4-5pm Pacific, so every evening run wrote a labor
  // row for a day that had not started.
  const endDate = businessQueryDate(new Date())
  const startDate = new Date(endDate)
  startDate.setUTCDate(startDate.getUTCDate() - (days - 1))

  try {
    const brands = await prisma.harriBrand.findMany({
      where: {
        active: true,
        ...(onlyStore ? { storeId: onlyStore } : {}),
      },
      select: { storeId: true, brandId: true, brandName: true },
      orderBy: { createdAt: "asc" },
    })

    if (brands.length === 0) {
      console.log("[harri.sync] no active brands found")
      return
    }

    // Newest stored labor day per store, in ONE query, so a store whose labor
    // fell behind (an outage longer than the window) is caught up from the day
    // after it. --days given by hand means exactly that window.
    const newest = daysArg
      ? []
      : await prisma.harriDailyLabor.groupBy({
          by: ["storeId"],
          where: { storeId: { in: brands.map((b) => b.storeId) } },
          _max: { date: true },
        })
    const newestByStore = new Map(newest.map((n) => [n.storeId, n._max.date]))

    console.log(
      `[harri.sync] window=${startDate.toISOString().slice(0, 10)}..${endDate
        .toISOString()
        .slice(0, 10)} brands=${brands.length}`
    )

    type Summary = {
      storeId: string
      brandId: number
      daysWritten: number
      positionsWritten: number
      alertsWritten: number
      error?: string
    }
    const summaries: Summary[] = []
    let totalDays = 0
    let totalAlerts = 0
    let totalChanged = 0
    let totalShifts = 0
    const { startDate: schedStart, endDate: schedEnd } = scheduleSyncWindow()

    for (const b of brands) {
      console.log(
        `[harri.sync] storeId=${b.storeId} brandId=${b.brandId} (${b.brandName ?? "—"})`
      )
      const storeStart = harriSyncStart({
        defaultStart: startDate,
        endDate,
        newestStored: newestByStore.get(b.storeId) ?? null,
      })
      if (storeStart < startDate) {
        console.log(
          `[harri.sync]   catching up from ${storeStart.toISOString().slice(0, 10)} (labor behind)`
        )
      }
      try {
        const sync = (from: Date) =>
          withScopedWrites(weeks(from, endDate), () =>
            runHarriLaborSync({
              storeId: b.storeId,
              startDate: from,
              endDate,
              triggeredBy: "github-actions",
            })
          )
        // One bad day fails the whole range and the newest stored day never
        // moves, so a failing catch-up would block today's labor for up to
        // 14 days. Fall back to the normal window once so today still lands.
        const r =
          storeStart < startDate
            ? await sync(storeStart).catch((err) => {
                console.warn(
                  `[harri.sync]   catch-up failed (${err instanceof Error ? err.message : String(err)}); retrying normal window`
                )
                return sync(startDate)
              })
            : await sync(startDate)
        console.log(
          `[harri.sync]   daysWritten=${r.daysWritten} positionsWritten=${r.positionsWritten} alertsWritten=${r.alertsWritten}`
        )
        totalDays += r.daysWritten
        totalAlerts += r.alertsWritten
        totalChanged += r.rowsChanged
        summaries.push({ storeId: b.storeId, brandId: b.brandId, ...r })
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        console.error(`[harri.sync]   FAILED: ${message}`)
        summaries.push({
          storeId: b.storeId,
          brandId: b.brandId,
          daysWritten: 0,
          positionsWritten: 0,
          alertsWritten: 0,
          error: message.slice(0, 300),
        })
      }
      // Schedule after labor, and never fails the run: labor cost is the
      // money figure, the schedule is planned hours (same as the API route).
      try {
        const sch = await withScopedWrites(weeks(schedStart, schedEnd), () =>
          runHarriScheduleSync({
            storeId: b.storeId,
            startDate: schedStart,
            endDate: schedEnd,
            triggeredBy: "github-actions",
          })
        )
        totalShifts += sch.shiftsWritten
        console.log(
          `[harri.sync]   schedule shiftsWritten=${sch.shiftsWritten} weeksEmpty=${sch.weeksEmpty}`
        )
      } catch (err) {
        console.warn(
          `[harri.sync]   schedule sync failed (labor kept): ${err instanceof Error ? err.message : String(err)}`
        )
      }
      if (brands.indexOf(b) < brands.length - 1) {
        await new Promise((r) => setTimeout(r, 1_500))
      }
    }

    // One bust for the whole run (query rules: bulk writes, one revalidate),
    // over the union of both windows, like the API route.
    if (totalChanged > 0 || totalShifts > 0) {
      const from = startDate < schedStart ? startDate : schedStart
      const to = endDate > schedEnd ? endDate : schedEnd
      await bustTags(["harri", "dash", ...monthTagsForRange(from, to)])
    }

    const failed = summaries.filter((s) => s.error).length
    console.log(
      `[harri.sync] done · totalDaysWritten=${totalDays} totalAlertsWritten=${totalAlerts} failed=${failed}/${brands.length}`
    )

    if (failed > 0) process.exit(1)
  } finally {
    await prisma.$disconnect()
  }
}

main().catch((err) => {
  console.error("[harri.sync] fatal:", err)
  process.exit(1)
})
