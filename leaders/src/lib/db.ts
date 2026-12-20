import "server-only"
import { Pool } from "pg"

/**
 * One pool per server instance. The board reads the dashboard's Neon database
 * (stores, crew, Harri job names) and keeps its own two tables there.
 */
const g = globalThis as unknown as { __leadersPool?: Pool }

export const pool =
  g.__leadersPool ??
  new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 3,
    idleTimeoutMillis: 10_000,
    ssl: process.env.DATABASE_URL?.includes("localhost") ? false : { rejectUnauthorized: true },
  })
if (process.env.NODE_ENV !== "production") g.__leadersPool = pool

export function accountId(): string {
  const id = process.env.LEADERS_ACCOUNT_ID
  if (!id) throw new Error("LEADERS_ACCOUNT_ID is not set")
  return id
}
