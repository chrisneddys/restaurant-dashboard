"use server"

import { revalidatePath } from "next/cache"
import { z } from "zod"
import { getSession, requireOwnerStore } from "@/lib/auth-scope"
import { bumpChecksGen } from "@/lib/checks/state-gate"
import { logger } from "@/lib/logger"
import { prisma } from "@/lib/prisma"
import type { ActionResult } from "./checks"

/**
 * The Checks report's one save: whether a task needs a photo. Starts from
 * `requireOwnerStore` like every checks action, and writes only a task on
 * that store's own checklist in the caller's account.
 */

const Input = z.object({ storeId: z.string().min(1).max(64), itemId: z.string().min(1).max(64), on: z.boolean() })

export async function setTaskPhoto(raw: z.input<typeof Input>): Promise<ActionResult> {
  const parsed = Input.safeParse(raw)
  if (!parsed.success) return { ok: false, error: "Couldn't save. Reload the page and try again." }
  const { storeId, itemId, on } = parsed.data
  try {
    const store = await requireOwnerStore(storeId)
    const accountId = (await getSession())?.user?.accountId
    if (!accountId) return { ok: false, error: "Unauthorized" }
    const { count } = await prisma.checkItem.updateMany({
      where: { id: itemId, section: { template: { storeId: store.id, store: { accountId } } } },
      data: { photoRequired: on },
    })
    if (count === 0) return { ok: false, error: "That task is no longer on the checklist." }
    revalidatePath("/dashboard/checks", "layout")
    revalidatePath("/m/checks", "layout")
    // Every open crew phone reads the list again on its next refresh.
    await bumpChecksGen()
    return { ok: true }
  } catch (err) {
    if (err instanceof Error && ["Unauthorized", "Forbidden", "Store not found"].includes(err.message)) return { ok: false, error: err.message }
    logger.error("[checks.report] photo switch failed", err)
    return { ok: false, error: "Couldn't save. Try again." }
  }
}
