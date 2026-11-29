import { count, currentSource } from "./meter"

type Extendable = { $extends: (extension: never) => unknown }

/**
 * Counts every Prisma operation under the source of the request it runs in,
 * as the metric `dbQueries`. `$allOperations` at the root sees model calls and
 * raw SQL alike. Applied to both clients (`@/lib/prisma` and
 * `@/lib/chat/prisma-chat`).
 *
 * What one count is: one call through Prisma (`findMany`, `update`,
 * `$queryRaw`, ...), NOT one SQL statement and not one round trip. A single
 * operation can run several statements: an `include` or nested `select` can
 * load each relation with its own query, a nested write or an upsert can run
 * several, and a batch `$transaction([...])` adds BEGIN and COMMIT around the
 * operations it counts one by one. So the figure is a floor on statements.
 * The Usage page calls it "database requests" and says so.
 *
 * Imports nothing from `next/*`: scripts use these clients too.
 */
export function withUsageCount<T extends Extendable>(client: T): T {
  return client.$extends({
    query: {
      $allOperations({ args, query }: { args: unknown; query: (args: unknown) => Promise<unknown> }) {
        count(currentSource(), "dbQueries")
        return query(args)
      },
    },
  } as never) as T
}
