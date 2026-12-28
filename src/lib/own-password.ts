import "server-only"
import bcrypt from "bcryptjs"
import { prisma } from "@/lib/prisma"
import { chargeAttemptKey, clearAttemptKey } from "@/lib/rate-limit"

/**
 * "Type your own password again", for a person who is already signed in.
 *
 * One count per person, shared by every place that asks (the developer keys,
 * changing the password, handing out developer access), so the tries are not
 * doubled by going to another page. Every try is counted before it is checked.
 */

/** Tries one person gets before waiting. */
export const OWN_PASSWORD_LIMIT = { limit: 5, windowMs: 15 * 60_000 }

/** The name is older than the sharing; kept so counts carry over. */
export function ownPasswordKey(userId: string): string {
  return `developer-keys-unlock:${userId}`
}

/** `wait`: too many tries, or the count cannot be kept right now. */
export type OwnPasswordCheck = "right" | "wrong" | "wait"

export const OWN_PASSWORD_WAIT = "Too many tries. Wait 15 minutes and try again"

/** Longest password bcrypt is asked to check. */
const MAX_PASSWORD = 200

export async function checkOwnPassword(userId: string, password: string): Promise<OwnPasswordCheck> {
  if (password === "" || password.length > MAX_PASSWORD) return "wrong"
  const key = ownPasswordKey(userId)
  if ((await chargeAttemptKey(key, OWN_PASSWORD_LIMIT)) !== "allowed") return "wait"
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { password: true, removedAt: true } })
  const right = user && !user.removedAt ? await bcrypt.compare(password, user.password) : false
  if (!right) {
    console.warn(JSON.stringify({ event: "own_password.wrong", userId, at: new Date().toISOString() }))
    return "wrong"
  }
  await clearAttemptKey(key)
  return "right"
}
