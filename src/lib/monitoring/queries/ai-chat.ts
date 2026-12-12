// AI spend + chat-turn analytics (AiUsageEvent, ChatTurn).
//
// EVERY QUERY HERE TAKES AN ACCOUNT, AND THAT IS NEW.
//
// Until 2026-09-19 not one of them had a tenant filter, and
// `getRecentNonOkChatTurns` returned `userMessage` and `assistantMessage`
// verbatim — one operator's typed questions and another operator's dollar
// figures in the same list. Nothing called these five, which is the only
// reason it was not a live leak; a barrel export with no filter is a landmine
// rather than a bug, so the fix is a REQUIRED parameter, not an optional one.
// A future caller now has to say whose rows it wants.
//
// Neither table carries an `accountId` column, so ownership is resolved the
// same way `adapters/monitoring-tabs.ts` resolves it: through whichever of the
// two nullable owner columns the row has. A row with neither belongs to no
// tenant and is nobody's to read.

import { prisma } from "@/lib/prisma"
import { Prisma } from "@/generated/prisma/client"
import { windowFromArg, truncLiteral, type TimeWindow } from "../time-range"

/**
 * The ownership predicate, as a fragment both tables can take.
 *
 * `AiUsageEvent` and `ChatTurn` both hold a nullable `userId` and a nullable
 * `storeId` and nothing else that names a tenant, so the account is reached
 * through `User` or `Store`. Written once because two copies of a tenancy
 * filter is how one of them ends up with the wrong column.
 */
function ownedBy(alias: string, accountId: string): Prisma.Sql {
  const a = Prisma.raw(`"${alias}"`)
  return Prisma.sql`(
    ${a}."userId" IN (SELECT id FROM "User" WHERE "accountId" = ${accountId})
    OR ${a}."storeId" IN (SELECT id FROM "Store" WHERE "accountId" = ${accountId})
  )`
}

/** AI cost rollup bucketed by hour (legacy `hours` arg) or by the bucket of a
 * {@link TimeWindow} from the global range control. Used by the command-bridge
 * sparkline. */
export async function getAiCostByHour(
  accountId: string,
  arg: number | TimeWindow = 24,
) {
  const { since, until, bucket } = windowFromArg(arg)
  const rows = await prisma.$queryRaw<{ bucket: Date; cost: number }[]>`
    SELECT
      date_trunc(${Prisma.raw(truncLiteral(bucket))}, e."occurredAt") AS bucket,
      SUM(e."estimatedCostUsd")::float AS cost
    FROM "AiUsageEvent" e
    WHERE e."occurredAt" >= ${since} AND e."occurredAt" <= ${until}
      AND ${ownedBy("e", accountId)}
    GROUP BY 1 ORDER BY 1 ASC
  `
  return rows.map((r) => ({ bucket: r.bucket, cost: Number(r.cost ?? 0) }))
}
