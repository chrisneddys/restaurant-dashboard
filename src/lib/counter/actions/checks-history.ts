"use server"

import { z } from "zod"
import { prisma } from "@/lib/prisma"
import { hasOwnerAccess } from "@/lib/auth"
import { getSession } from "@/lib/auth-scope"
import { logger } from "@/lib/logger"
import type { ActionResult } from "./checks"

const Input = z.object({ markIds: z.array(z.string().min(1).max(60)).min(1).max(60), fixed: z.boolean() })

/**
 * "Fixed" on a note the crew wrote (History > Problems > Still to fix), and
 * its Undo. The same words written on several nights are one row there, so it
 * takes every tick that carries them; all or nothing, each in the caller's
 * account. Only the notes' own rows change: the checks, their records and the
 * crew's phones stay as they are, so no page is rebuilt for it.
 */
export async function setNoteFixed(raw: z.input<typeof Input>): Promise<ActionResult> {
  try {
    const { markIds, fixed } = Input.parse(raw)
    const ids = [...new Set(markIds)]
    const session = await getSession()
    if (!session?.user) throw new Error("Unauthorized")
    if (!hasOwnerAccess(session.user.role)) throw new Error("Forbidden")
    const where = { id: { in: ids }, note: { not: null }, store: { accountId: session.user.accountId } }
    if ((await prisma.checkMark.count({ where })) !== ids.length) return { ok: false, error: "That note is no longer there." }
    await prisma.checkMark.updateMany({
      where,
      data: fixed ? { fixedAt: new Date(), fixedBy: session.user.name?.trim() || "Owner" } : { fixedAt: null, fixedBy: null },
    })
    return { ok: true }
  } catch (err) {
    logger.error("[checks-history] marking a note fixed failed", err)
    return { ok: false, error: "That did not save. Try again." }
  }
}
