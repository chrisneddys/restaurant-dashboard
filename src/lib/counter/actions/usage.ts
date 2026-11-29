"use server"

import { revalidatePath } from "next/cache"
import { getSession } from "@/lib/auth-scope"
import { prisma } from "@/lib/prisma"
import { checkCpuFigure, checkKey } from "@/lib/usage/usage-input"

/**
 * Monitoring > Usage: key end dates (`ServiceKey`) and Vercel's own CPU figure
 * typed in from its dashboard (`ServiceUsage`, service "vercel", metric
 * "cpuDashboard", in seconds). Neither holds a secret.
 *
 * Developer only, checked here on every call: the page shows the forms to a
 * developer, but a server action is a public POST and the page is not the
 * gate. These rows are app-wide, not per account (one deployment, one set of
 * limits; see the Usage adapter), so there is no `accountId` to filter by.
 *
 * Every input is checked by `usage-input.ts` before anything is written. One
 * write per call and one revalidate for each of the two pages.
 */

export type UsageActResult = { ok: true } | { ok: false; error: string }

class Refused extends Error {}

async function requireDeveloper(): Promise<void> {
  const session = await getSession()
  if (!session?.user?.id) throw new Refused("You're signed out. Sign in again")
  if (session.user.role !== "DEVELOPER") throw new Refused("Only a developer can change these")
}

function done(): UsageActResult {
  revalidatePath("/dashboard/admin/monitoring/usage")
  revalidatePath("/m/monitoring/usage")
  return { ok: true }
}

async function guard(fn: () => Promise<UsageActResult>): Promise<UsageActResult> {
  try {
    return await fn()
  } catch (err) {
    if (err instanceof Refused) return { ok: false, error: err.message }
    const code = (err as { code?: unknown } | null)?.code
    if (code === "P2002") return { ok: false, error: "That service already has a key with that name" }
    if (code === "P2025") return { ok: false, error: "That key was removed meanwhile. Reload the page" }
    console.error("[usage] action failed", err)
    return { ok: false, error: "That didn't save. Try again" }
  }
}

/** Add a key end date, or change one (`id` set). */
export async function saveServiceKey(input: unknown): Promise<UsageActResult> {
  return guard(async () => {
    await requireDeveloper()
    const checked = checkKey(input)
    if (!checked.ok) return checked
    const { id, ...data } = checked.value
    if (id) await prisma.serviceKey.update({ where: { id }, data })
    else await prisma.serviceKey.create({ data })
    return done()
  })
}

export async function deleteServiceKey(id: unknown): Promise<UsageActResult> {
  return guard(async () => {
    await requireDeveloper()
    if (typeof id !== "string" || id === "") return { ok: false, error: "Nothing to remove" }
    await prisma.serviceKey.delete({ where: { id } })
    return done()
  })
}

/** Vercel's dashboard figure for function CPU time this month, as hours and minutes. */
export async function saveVercelCpuFigure(input: unknown): Promise<UsageActResult> {
  return guard(async () => {
    await requireDeveloper()
    const checked = checkCpuFigure(input)
    if (!checked.ok) return checked
    await prisma.serviceUsage.create({
      data: { service: "vercel", metric: "cpuDashboard", value: checked.value, ok: true, note: "typed in from Vercel's dashboard" },
    })
    return done()
  })
}
