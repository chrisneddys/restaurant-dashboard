/**
 * Keep the order tables' visibility maps fresh, so the app's order reads stay
 * index-only.
 *
 * Every fee and sales figure built from raw orders (Overview, P&L, store
 * pages, Analytics) reads `OtterOrder` through the covering index
 * `OtterOrder_store_time_fees_idx`. An index-only scan only skips the table
 * for pages Postgres has marked all-visible, and only VACUUM sets that mark.
 * Autovacuum waits for 20% of a table to change, and the database sleeps
 * between visits, so on 2026-12-19 the order table had last been vacuumed on
 * 2026-11-17 and 40% of its pages were unmarked: the read fetched 46,915 table
 * rows it did not need. Measured on a fresh (cold) Neon compute, the 9-week fee
 * read behind `/m` took 1,690 ms before a VACUUM and 161 ms after
 * (13,309 -> 1,496 pages). See docs/query-rules.md.
 *
 * The order sync is the only regular writer of these tables, so it runs this
 * once at the end of a run that wrote anything. A VACUUM after a fresh one
 * only visits the pages changed since, which is seconds. Best effort: a
 * failure is logged and never fails the sync.
 */

/** Anything that can run one raw statement — the app's client, or a test double. */
type RawExec = { $executeRawUnsafe(query: string): Promise<unknown> }

/** The tables the order sync writes, in the order it writes them. */
export const ORDER_TABLES = ["OtterOrder", "OtterOrderItem", "OtterOrderSubItem"] as const

export const ORDER_TABLES_VACUUM_SQL = `VACUUM (ANALYZE) ${ORDER_TABLES.map((t) => `"${t}"`).join(", ")}`

/** Returns how long the VACUUM took in ms, or null when it failed. */
export async function vacuumOrderTables(db: RawExec, log: (msg: string) => void = console.log): Promise<number | null> {
  const started = Date.now()
  try {
    // VACUUM cannot run inside a transaction block; `$executeRawUnsafe` on its
    // own is a single statement on a pooled connection, which is not one.
    await db.$executeRawUnsafe(ORDER_TABLES_VACUUM_SQL)
    const ms = Date.now() - started
    log(`[order-tables-vacuum] ${ORDER_TABLES.join(", ")} vacuumed in ${ms} ms`)
    return ms
  } catch (err) {
    log(`[order-tables-vacuum] skipped: ${err instanceof Error ? err.message : String(err)}`)
    return null
  }
}
