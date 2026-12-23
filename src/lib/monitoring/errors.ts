import { prisma } from "@/lib/prisma"
import { Prisma } from "@/generated/prisma/client"

type ErrorSource =
  | "api"
  | "server-action"
  | "cron"
  | "client"
  | "alerter"
  | "cache"
  | "uncaught"
  /** A page failed to render on the server (Next's onRequestError). */
  | "render"
  /** One section of a page failed to load; the rest of the page still showed. */
  | "section"
  | "proxy"
  /** The app caught it, logged it and carried on (`handled-errors.ts`). */
  | "log"

/**
 * Persist one error. Never throws; logs and swallows internal failures so the
 * recorder cannot itself crash the caller.
 */
export async function recordError(args: {
  source: ErrorSource
  route?: string | null
  method?: string | null
  status?: number | null
  message: string
  stack?: string | null
  userId?: string | null
  storeId?: string | null
  metadata?: Record<string, unknown> | null
}): Promise<void> {
  // Marks a row from the live site, so one written by a developer's machine
  // pointed at the live database is never filed as a live error.
  const metadata = process.env.VERCEL_ENV === "production" ? { ...args.metadata, live: true } : args.metadata
  try {
    await prisma.errorEvent.create({
      data: {
        source: args.source,
        route: args.route ?? null,
        method: args.method ?? null,
        status: args.status ?? null,
        message: args.message.slice(0, 8000),
        stack: args.stack?.slice(0, 16000) ?? null,
        userId: args.userId ?? null,
        storeId: args.storeId ?? null,
        metadata: metadata ? (metadata as Prisma.InputJsonValue) : Prisma.DbNull,
      },
    })
  } catch (err) {
    console.error("[record-error] write failed", err)
  }
}
