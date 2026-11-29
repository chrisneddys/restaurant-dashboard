/**
 * Keeps `UsageHour` to 35 days. Older hours are added up by store-local day
 * into `UsageDay` and removed, in one statement, so a failure moves nothing.
 * Called from the nightly retention job (`/api/cron/retention`).
 */
export const USAGE_HOUR_DAYS = 35
/** The stores' time zone: a "day" on the Usage page is a store day. */
export const USAGE_TIME_ZONE = "America/Los_Angeles"

type RawClient = {
  $executeRaw: (query: TemplateStringsArray, ...values: unknown[]) => Promise<number>
}

/** Returns the number of day rows written. */
export async function rollOldUsageHours(db: RawClient, now = new Date()): Promise<number> {
  const hour = 3_600_000
  const cutoff = new Date(Math.floor(now.getTime() / hour) * hour - USAGE_HOUR_DAYS * 24 * hour)
  return db.$executeRaw`
    WITH moved AS (
      DELETE FROM "UsageHour" WHERE "hour" < ${cutoff} RETURNING "hour", "source", "metric", "value"
    )
    INSERT INTO "UsageDay" ("date", "source", "metric", "value")
    SELECT ("hour" AT TIME ZONE 'UTC' AT TIME ZONE ${USAGE_TIME_ZONE})::date, "source", "metric", sum("value")
    FROM moved
    GROUP BY 1, 2, 3
    ON CONFLICT ("date", "source", "metric")
    DO UPDATE SET "value" = "UsageDay"."value" + EXCLUDED."value"
  `
}
