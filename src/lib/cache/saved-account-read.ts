import { cache } from "react"
import { cached } from "./cached"
import { CLOSED_RANGE_TTL, closedGeneration } from "./closed-range"

/**
 * An account-wide read that is not dated, saved in Redis under the global
 * generation (`cache:closed-gen`).
 *
 * ## When this is the right key
 *
 * Only for a read whose every table is in `FIGURE_MODELS` and whose every
 * writer goes through the app's Prisma client OUTSIDE `withScopedWrites`. Such
 * a write bumps the generation after it lands (the hook in `@/lib/prisma`),
 * the version here is read before the data, and so rows loaded before a write
 * are saved under a generation that write retires. A scoped writer bumps only
 * day counters, which this key does not read: a read that a scoped sync can
 * change does not belong here. Neither does one that depends on today.
 *
 * The first user is `batchCanonicalCosts`; the table of its writers, and why
 * each moves the generation, is in its module comment.
 *
 * ## The key
 *
 * `name` (with its payload shape), the account (the tenancy boundary), the
 * build, and the generation. The build is there because the answer is a
 * function of code as well as rows: a deploy that changes a costing rule
 * moves no counter, and without it the old answer would be served for up to
 * the TTL after the deploy. Every deploy therefore starts these reads cold.
 *
 * ## The TTL
 *
 * `CLOSED_RANGE_TTL`, the backstop the closed-range figures already use for
 * the same writers no hook sees: a script run without the Upstash env, SQL
 * typed into Neon by hand.
 *
 * ## Not saved
 *
 * Without Redis (then `read` simply runs), or when the generation read fails.
 * `cached` hands back JSON and never stores a null: the caller encodes
 * anything that is not plain JSON and revives it.
 */

/** The backstop for an unseen write. */
export const SAVED_ACCOUNT_TTL = CLOSED_RANGE_TTL

/** The deploy's code, as far as the platform says; `local` in dev and tests. */
export function buildIdentity(env: Record<string, string | undefined> = process.env): string {
  const id = env.VERCEL_GIT_COMMIT_SHA || env.VERCEL_DEPLOYMENT_ID
  return id ? id.slice(0, 12) : "local"
}

/** A saved read's Redis key (before the environment namespace `cached` adds). */
export const savedAccountKey = (name: string, accountId: string, build: string, generation: string) =>
  `counter:${name}:${accountId}:b${build}:g${generation}`

/**
 * One GET per render for every saved account read on the page. Outside a
 * render (route handlers, server actions) React's `cache` does not share, so
 * each call reads it fresh, which is what a write-then-read action needs.
 */
const generationThisRequest = cache(async (): Promise<string | null | "failed"> => {
  try {
    return await closedGeneration()
  } catch (err) {
    console.error("[cache] closed generation read failed", err)
    return "failed"
  }
})

export async function savedAccountRead<T>(
  name: string,
  accountId: string,
  read: () => Promise<T>,
): Promise<T> {
  const generation = await generationThisRequest()
  if (generation === null || generation === "failed") return read()
  return cached(savedAccountKey(name, accountId, buildIdentity(), generation), SAVED_ACCOUNT_TTL, [], read)
}
