"use server"

import { revalidatePath } from "next/cache"
import { z } from "zod"
import { prisma } from "@/lib/prisma"
import { hasOwnerAccess } from "@/lib/auth"
import { getSession, requireOwnerStore } from "@/lib/auth-scope"
import { shortStoreName } from "@/lib/checks/names"
import { isUniqueViolation, isWeakPin, OWNER_OFF, pickPin } from "@/lib/checks/setup"
import { setChecksQuietUntil } from "@/lib/checks/quiet"
import { bumpChecksGen } from "@/lib/checks/state-gate"
import {
  setCrewActive,
  setCrewCanCount,
  syncStoreCrew,
  updateCrewMember,
  type ActionResult,
} from "@/lib/counter/actions/checks"

/**
 * Saves for the Crew & PINs page that cover one person at every store they
 * work at. The ones that change a person's details or switches run the same
 * single-store action for each place, so its checks (owner, account, phone,
 * email, PIN) apply to every one. Owners only, like the rest.
 */

/** The owner's account, asked for before anything is read. */
function ownerAccount(session: Awaited<ReturnType<typeof getSession>>): string {
  if (!session?.user) throw new Error("Unauthorized")
  if (!hasOwnerAccess(session.user.role)) throw new Error("Forbidden")
  return session.user.accountId
}

const Ids = z.array(z.string().min(1).max(40)).min(1).max(20)
const FourDigits = z.string().regex(/^\d{4}$/, "A PIN is exactly 4 digits")

async function atEveryStore(crewIds: string[], save: (crewId: string) => Promise<ActionResult>): Promise<ActionResult> {
  const ids = Ids.safeParse([...new Set(crewIds)])
  if (!ids.success) return { ok: false, error: "Pick someone first" }
  const done = await Promise.all(ids.data.map(save))
  const bad = done.find((r) => !r.ok)
  if (!bad) return done[0]
  return done.some((r) => r.ok) ? { ok: false, error: "That saved at one store but not every store. Try again." } : bad
}

/** "Can sign in" on or off, at every store in the list. */
export async function setPersonActive(input: { crewIds: string[]; active: boolean }): Promise<ActionResult> {
  return atEveryStore(input.crewIds, (crewId) => setCrewActive({ crewId, active: input.active }))
}

/** "Does inventory" on or off, at every store in the list. */
export async function setPersonCanCount(input: { crewIds: string[]; canCount: boolean }): Promise<ActionResult> {
  return atEveryStore(input.crewIds, (crewId) => setCrewCanCount({ crewId, canCount: input.canCount }))
}

type Details = { firstName: string; lastName: string; email: string; phone: string }

/**
 * Changes to a name, phone or email, made at every store in the list. Only
 * what is sent changes: two stores may hold different numbers for the same
 * person, and fixing the name must not copy one over the other. PINs are not
 * touched.
 */
export async function savePerson(input: { crewIds: string[]; changes: Partial<Details> }): Promise<ActionResult> {
  const { changes } = input
  let accountId: string
  try {
    accountId = ownerAccount(await getSession())
  } catch (err) {
    return fail(err)
  }
  return atEveryStore(input.crewIds, async (crewId) => {
    const now = await prisma.crewMember.findFirst({ where: { id: crewId, store: { accountId } }, select: { firstName: true, lastName: true, email: true } })
    if (!now) return { ok: false, error: "Store not found" }
    return updateCrewMember({
      crewId,
      firstName: changes.firstName ?? now.firstName,
      lastName: changes.lastName ?? now.lastName ?? "",
      email: changes.email ?? now.email ?? "",
      phone: changes.phone,
      pin: "",
    })
  })
}

const SAVE_FAILED = "Couldn't save. Try again."
const PIN_TAKEN = "Someone at this store already has that PIN"

function fail(err: unknown): { ok: false; error: string } {
  if (err instanceof z.ZodError) return { ok: false, error: err.issues[0]?.message ?? SAVE_FAILED }
  if (err instanceof Error && ["Unauthorized", "Forbidden", "Store not found"].includes(err.message)) return { ok: false, error: err.message }
  if (isUniqueViolation(err)) return { ok: false, error: PIN_TAKEN }
  console.error("[checks.crew.action]", err)
  return { ok: false, error: SAVE_FAILED }
}

/** The same wake-ups as every other checks save: both page trees, the cron and open crew phones. */
async function changed() {
  revalidatePath("/dashboard/checks", "layout")
  revalidatePath("/m/checks", "layout")
  await Promise.all([setChecksQuietUntil(null), bumpChecksGen()])
}

const ROW = { id: true, storeId: true, pin: true, active: true, inactiveReason: true } as const

const PinInput = z.object({
  crewId: z.string().min(1).max(40),
  pin: FourDigits.refine((p) => !isWeakPin(p), "Too easy to guess. Skip repeats like 1111 and runs like 1234."),
  /** Only for Undo: when the PIN being put back was emailed. */
  emailedAt: z.string().datetime().nullable().optional(),
})

/**
 * A new PIN for one person at one store. The old one stops working at once,
 * and "emailed" is cleared, because what was emailed is no longer their PIN.
 */
export async function changeCrewPin(raw: z.input<typeof PinInput>): Promise<ActionResult> {
  try {
    const accountId = ownerAccount(await getSession())
    const input = PinInput.parse(raw)
    const crew = await prisma.crewMember.findFirst({ where: { id: input.crewId, store: { accountId } }, select: ROW })
    if (!crew) throw new Error("Store not found")
    if (!crew.active) return { ok: false, error: "Turn this person on before giving them a PIN" }
    if (crew.pin === input.pin) return { ok: true }
    // The store and PIN are unique together, so a PIN someone else has is refused by the write itself.
    await prisma.crewMember.update({
      where: { id: crew.id },
      data: { pin: input.pin, pinEmailedAt: input.emailedAt ? new Date(input.emailedAt) : null },
    })
    await changed()
    return { ok: true }
  } catch (err) {
    return fail(err)
  }
}

const UndoInput = z.array(z.object({ crewId: z.string().min(1).max(40), pin: FourDigits, canCount: z.boolean() })).min(1).max(20)

/**
 * Undo for "Can sign in" off: the same PINs work again, and inventory is as
 * it was. Only for people the owner switched off. If someone was given the
 * old PIN in between, they get a new one and the message says so.
 */
export async function undoPersonOff(raw: z.input<typeof UndoInput>): Promise<ActionResult> {
  try {
    const accountId = ownerAccount(await getSession())
    const was = new Map(UndoInput.parse(raw).map((r) => [r.crewId, r]))
    const rows = await prisma.crewMember.findMany({ where: { id: { in: [...was.keys()] }, store: { accountId } }, select: ROW })
    if (rows.length !== was.size) throw new Error("Store not found")
    const storeIds = [...new Set(rows.map((r) => r.storeId))]
    const off = rows.filter((r) => !r.active && r.inactiveReason === OWNER_OFF)
    const inUse = await prisma.crewMember.findMany({ where: { storeId: { in: storeIds }, pin: { not: null } }, select: { storeId: true, pin: true } })
    let fresh = false
    await prisma.$transaction(
      off.map((r) => {
        const taken = new Set(inUse.filter((x) => x.storeId === r.storeId).map((x) => x.pin!))
        const old = was.get(r.id)!
        const pin = taken.has(old.pin) ? pickPin(taken) : old.pin
        fresh ||= pin !== old.pin
        return prisma.crewMember.update({ where: { id: r.id }, data: { active: true, inactiveReason: null, pin, canCount: old.canCount } })
      }),
    )
    await changed()
    return { ok: true, message: fresh ? "Back on with a new PIN, because someone else has the old one now." : undefined }
  } catch (err) {
    return fail(err)
  }
}

type HarriNews = { ok: true; store: string; added: string[]; gone: string[]; note: string | null } | { ok: false; error: string }

/**
 * "Get the latest from Harri" for one store, saying who is new and who is
 * gone. The page asks store by store: each one can take a while, and a store
 * that fails must not hide what the others found.
 */
export async function getLatestFromHarri(input: { storeId: string }): Promise<HarriNews> {
  try {
    const store = await requireOwnerStore(input.storeId)
    const read = () =>
      prisma.crewMember.findMany({ where: { storeId: store.id }, select: { id: true, firstName: true, active: true } })
    const before = new Map((await read()).map((c) => [c.id, c.active]))
    const r = await syncStoreCrew({ storeId: store.id })
    if (!r.ok) return r
    const after = await read()
    return {
      ok: true,
      store: shortStoreName(store.name),
      added: after.filter((c) => c.active && !before.get(c.id)).map((c) => c.firstName),
      gone: after.filter((c) => !c.active && before.get(c.id)).map((c) => c.firstName),
      // What the sync says after its counts: Harri did not answer, or sent no schedule.
      note: r.message?.match(/ (Harri didn't .*)$/)?.[1] ?? null,
    }
  } catch (err) {
    return fail(err)
  }
}
