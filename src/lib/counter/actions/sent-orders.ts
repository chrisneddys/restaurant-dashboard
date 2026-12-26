"use server"

import { revalidatePath } from "next/cache"
import { z } from "zod"
import { hasOwnerAccess } from "@/lib/auth"
import { getSession } from "@/lib/auth-scope"
import { loadStoreOrderBoard, saved } from "@/lib/counter/adapters/inventory-home"
import { NO_VENDOR } from "@/lib/counter/draft-orders"
import type { OrderBoard } from "@/lib/counter/inventory-home"
import type { SentLine } from "@/lib/counter/sent-orders"
import type { Prisma } from "@/generated/prisma/client"
import { prisma } from "@/lib/prisma"

type Failed = { ok: false; error: string }
type Result = { ok: true } | Failed
const SIGNED_OUT: Failed = { ok: false, error: "Sign in again to do this." }
const CHANGED: Failed = { ok: false, error: "This list has changed. Close it and look again." }
/** The same order by the same person this soon after is the same tap twice. */
const SAME_ORDER_MS = 30_000

const SentInput = z.object({
  storeId: z.string().min(1),
  vendor: z.string().min(1),
  lines: z.array(z.object({ id: z.string().min(1), qty: z.number().positive().max(100_000) })).min(1).max(300),
})

function refresh() {
  for (const path of ["/dashboard/count", "/m/count"]) revalidatePath(path, "layout")
  for (const path of ["/dashboard/decisions", "/m/decisions"]) revalidatePath(path)
}

/**
 * "I sent this order" on To order. Nothing is sent from here: it keeps what
 * was asked for, so it is not suggested again and its bill can be checked.
 * The page says which items and how many; names, boxes and sizes are the
 * store's own draft's, read here again. Gives the order's id, for Undo.
 */
export async function markOrderSent(raw: z.input<typeof SentInput>): Promise<{ ok: true; id: string } | Failed> {
  const session = await getSession()
  if (!session?.user || !hasOwnerAccess(session.user.role)) return SIGNED_OUT
  const { accountId, id: userId } = session.user
  const parsed = SentInput.safeParse(raw)
  if (!parsed.success || parsed.data.vendor === NO_VENDOR) return { ok: false, error: "There is nothing on this order to mark." }
  const input = parsed.data
  const [board, same] = await Promise.all([
    // Only the account's own stores have a board, so another account's store stops here.
    // To order's page has just saved every store's; when it is not there, only this store's draft is read.
    saved<OrderBoard>("order", accountId, async () => null).then((all) => all ?? loadStoreOrderBoard(accountId, input.storeId)),
    prisma.sentOrder.findMany({
      where: { accountId, storeId: input.storeId, vendorName: input.vendor, createdByUserId: userId, undoneAt: null, sentAt: { gte: new Date(Date.now() - SAME_ORDER_MS) } },
      select: { id: true, lines: true },
    }),
  ])
  const asked = (ls: ReadonlyArray<{ id: string; qty: number }>) => ls.map((l) => `${l.id}:${l.qty}`).sort().join()
  const twice = same.find((o) => asked(o.lines as unknown as SentLine[]) === asked(input.lines))
  if (twice) return { ok: true, id: twice.id }
  const rows = new Map((board?.stores.find((s) => s.id === input.storeId)?.vendors.find((v) => v.vendor === input.vendor)?.rows ?? []).map((r) => [r.id, r]))
  if (input.lines.some((l) => !rows.has(l.id))) return CHANGED
  const lines: SentLine[] = input.lines.map((l) => {
    const r = rows.get(l.id)!
    return { id: r.id, name: r.name, qty: l.qty, buy: { one: r.buy.one, noun: r.buy.noun }, per: r.per }
  })
  const { id } = await prisma.sentOrder.create({
    data: { accountId, storeId: input.storeId, vendorName: input.vendor, createdByUserId: userId, lines: lines as unknown as Prisma.InputJsonValue },
    select: { id: true },
  })
  refresh()
  return { ok: true, id }
}

/** Marked by mistake: its items can be ordered again. */
export async function undoOrderSent(input: { id: string }): Promise<Result> {
  const session = await getSession()
  if (!session?.user || !hasOwnerAccess(session.user.role)) return SIGNED_OUT
  if (typeof input.id !== "string") return CHANGED
  await prisma.sentOrder.updateMany({ where: { id: input.id, accountId: session.user.accountId, undoneAt: null }, data: { undoneAt: new Date() } })
  refresh()
  return { ok: true }
}
