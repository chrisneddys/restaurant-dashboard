"use server"

import { revalidatePath } from "next/cache"
import { hasOwnerAccess } from "@/lib/auth"
import { getSession } from "@/lib/auth-scope"
import { prisma } from "@/lib/prisma"
import { normalizeVendorName, vendorMatchKey } from "@/lib/vendor-normalize"

const MAX_DAYS = 30

/**
 * How many days a vendor takes to arrive, typed by the owner on To order. The
 * one place it is kept (`VendorLeadTime`): To order, Week ahead and Ask read
 * it. `sampleSize` 0 marks a typed figure, not one worked out from bills.
 */
export async function saveVendorDays(input: { vendor: string; days: number }): Promise<{ ok: true } | { ok: false; error: string }> {
  const session = await getSession()
  if (!session?.user || !hasOwnerAccess(session.user.role)) return { ok: false, error: "Sign in again to change this." }
  const vendor = typeof input.vendor === "string" ? normalizeVendorName(input.vendor) : ""
  const { days } = input
  if (!Number.isInteger(days) || days < 0 || days > MAX_DAYS) return { ok: false, error: `Type a whole number of days, 0 to ${MAX_DAYS}.` }
  const { accountId } = session.user
  // Only a vendor this account has a bill from.
  const key = vendorMatchKey(vendor)
  const [billed, kept] = await Promise.all([
    prisma.invoice.findMany({ where: { accountId }, distinct: ["vendorName"], select: { vendorName: true } }),
    prisma.vendorLeadTime.findMany({ where: { accountId }, select: { vendorNameNormalized: true } }),
  ])
  if (!key || !billed.some((b) => vendorMatchKey(b.vendorName) === key)) return { ok: false, error: "There is no bill from that vendor." }
  const set = { medianLeadDays: days, sampleSize: 0, lastComputedAt: new Date() }
  // One row per vendor, whichever of its spellings it was first kept under.
  const name = kept.find((k) => vendorMatchKey(k.vendorNameNormalized) === key)?.vendorNameNormalized ?? vendor
  await prisma.vendorLeadTime.upsert({
    where: { accountId_vendorNameNormalized: { accountId, vendorNameNormalized: name } },
    create: { accountId, vendorNameNormalized: name, ...set },
    update: set,
  })
  revalidatePath("/dashboard/count", "layout")
  revalidatePath("/m/count", "layout")
  revalidatePath("/dashboard/decisions")
  revalidatePath("/m/decisions")
  return { ok: true }
}
