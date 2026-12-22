"use server"

import { revalidatePath } from "next/cache"
import { getSession } from "@/lib/auth-scope"
import { prisma } from "@/lib/prisma"

/** Mark one review handled, or put it back. Found by id and account, so another account's id changes nothing. */
export async function setReviewHandled(id: string, handled: boolean): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const session = await getSession()
    if (!session?.user) return { ok: false, error: "Sign in again to save." }
    const by = session.user.name?.trim() || null
    const { count } = await prisma.otterRating.updateMany({
      where: { id: String(id), store: { accountId: session.user.accountId } },
      data: handled ? { handledAt: new Date(), handledBy: by } : { handledAt: null, handledBy: null },
    })
    if (count === 0) return { ok: false, error: "That review is not here any more." }
    // Every page is rendered per request; this drops the copies the browser holds, a store's day included.
    revalidatePath("/dashboard/analytics/reviews")
    revalidatePath("/m/analytics/reviews")
    return { ok: true }
  } catch (err) {
    console.error("[reviews.action]", err)
    return { ok: false, error: "Couldn't save. Try again." }
  }
}
