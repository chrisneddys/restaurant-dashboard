// Monitoring > Usage actions. Pinned: only a developer gets through; nothing is
// written from input that fails its check; one write and both pages revalidated.

import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("next-auth", () => ({ getServerSession: vi.fn() }))
vi.mock("@/lib/auth", () => ({ authOptions: {} }))
vi.mock("@/lib/prisma", () => ({
  prisma: {
    serviceKey: { create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    serviceUsage: { create: vi.fn() },
  },
}))

import { getServerSession } from "next-auth"
import { revalidatePath } from "next/cache"
import { prisma } from "@/lib/prisma"
import { deleteServiceKey, saveServiceKey, saveVercelCpuFigure } from "@/lib/counter/actions/usage"
import { checkCpuFigure, checkKey, parseDay } from "@/lib/usage/usage-input"

const asMock = (fn: unknown) => fn as ReturnType<typeof vi.fn>
const DEV = { user: { id: "u_dev", role: "DEVELOPER", accountId: "acc_1", name: "Dev", email: "d@x.test" } }
const OWNER = { user: { ...DEV.user, id: "u_own", role: "OWNER" } }
const KEY = { service: "microsoft", label: "  Sign-in   secret ", endsAt: "2027-01-12", note: "" }

beforeEach(() => {
  vi.clearAllMocks()
  asMock(getServerSession).mockResolvedValue(DEV)
})

describe("checking typed input", () => {
  it("reads a real calendar date and refuses an impossible one", () => {
    expect(parseDay("2027-01-12")?.toISOString()).toBe("2027-01-12T00:00:00.000Z")
    expect(parseDay("2027-02-30")).toBeNull()
    expect(parseDay("12/01/2027")).toBeNull()
    expect(parseDay("1999-01-01")).toBeNull()
  })

  it("cleans a key and says what is wrong with a bad one", () => {
    expect(checkKey(KEY)).toEqual({
      ok: true,
      value: { id: null, service: "microsoft", label: "Sign-in secret", endsAt: new Date("2027-01-12T00:00:00Z"), note: null },
    })
    expect(checkKey({ ...KEY, service: "nope" })).toEqual({ ok: false, error: "Pick a service from the list" })
    expect(checkKey({ ...KEY, label: "  " }).ok).toBe(false)
    expect(checkKey({ ...KEY, label: "x".repeat(61) }).ok).toBe(false)
    expect(checkKey({ ...KEY, endsAt: "2027-13-01" })).toEqual({ ok: false, error: "That end date is not a real date" })
    expect(checkKey({ ...KEY, endsAt: "", note: "" }).ok).toBe(false)
    expect(checkKey({ ...KEY, endsAt: "", note: "Deploy token, never ends" })).toMatchObject({ ok: true, value: { endsAt: null } })
    expect(checkKey({ ...KEY, note: "n".repeat(201) }).ok).toBe(false)
    expect(checkKey({ ...KEY, id: 7 }).ok).toBe(false)
    expect(checkKey(null).ok).toBe(false)
  })

  it("turns hours and minutes into seconds, within a month", () => {
    expect(checkCpuFigure({ hours: "3", minutes: "38" })).toEqual({ ok: true, value: 13_080 })
    expect(checkCpuFigure({ hours: "", minutes: "45" })).toEqual({ ok: true, value: 2_700 })
    expect(checkCpuFigure({ hours: "3", minutes: "60" }).ok).toBe(false)
    expect(checkCpuFigure({ hours: "3.5", minutes: "0" }).ok).toBe(false)
    expect(checkCpuFigure({ hours: "-1", minutes: "0" }).ok).toBe(false)
    expect(checkCpuFigure({ hours: "745", minutes: "0" }).ok).toBe(false)
    expect(checkCpuFigure({ hours: "0", minutes: "0" }).ok).toBe(false)
  })
})

describe("saveServiceKey", () => {
  it("adds a key, then revalidates the desk and phone pages", async () => {
    expect(await saveServiceKey(KEY)).toEqual({ ok: true })
    expect(prisma.serviceKey.create).toHaveBeenCalledWith({
      data: { service: "microsoft", label: "Sign-in secret", endsAt: new Date("2027-01-12T00:00:00Z"), note: null },
    })
    expect(prisma.serviceKey.update).not.toHaveBeenCalled()
    expect(revalidatePath).toHaveBeenCalledWith("/dashboard/admin/monitoring/usage")
    expect(revalidatePath).toHaveBeenCalledWith("/m/monitoring/usage")
  })

  it("changes an existing key by its id", async () => {
    await saveServiceKey({ ...KEY, id: "k1" })
    expect(prisma.serviceKey.update).toHaveBeenCalledWith({
      where: { id: "k1" },
      data: { service: "microsoft", label: "Sign-in secret", endsAt: new Date("2027-01-12T00:00:00Z"), note: null },
    })
  })

  it("refuses an owner and a signed-out caller, writing nothing", async () => {
    asMock(getServerSession).mockResolvedValue(OWNER)
    expect(await saveServiceKey(KEY)).toEqual({ ok: false, error: "Only a developer can change these" })
    asMock(getServerSession).mockResolvedValue(null)
    expect(await saveServiceKey(KEY)).toEqual({ ok: false, error: "You're signed out. Sign in again" })
    expect(prisma.serviceKey.create).not.toHaveBeenCalled()
  })

  it("writes nothing for bad input", async () => {
    expect(await saveServiceKey({ ...KEY, endsAt: "soon" })).toEqual({ ok: false, error: "That end date is not a real date" })
    expect(prisma.serviceKey.create).not.toHaveBeenCalled()
    expect(revalidatePath).not.toHaveBeenCalled()
  })

  it("says so in words when the name is taken", async () => {
    asMock(prisma.serviceKey.create).mockRejectedValue(Object.assign(new Error("unique"), { code: "P2002" }))
    expect(await saveServiceKey(KEY)).toEqual({ ok: false, error: "That service already has a key with that name" })
  })
})

describe("deleteServiceKey", () => {
  it("removes one key for a developer only", async () => {
    expect(await deleteServiceKey("k1")).toEqual({ ok: true })
    expect(prisma.serviceKey.delete).toHaveBeenCalledWith({ where: { id: "k1" } })
    asMock(getServerSession).mockResolvedValue(OWNER)
    expect((await deleteServiceKey("k2")).ok).toBe(false)
    expect(prisma.serviceKey.delete).toHaveBeenCalledTimes(1)
    asMock(getServerSession).mockResolvedValue(DEV)
    expect((await deleteServiceKey(42)).ok).toBe(false)
  })
})

describe("saveVercelCpuFigure", () => {
  it("stores Vercel's figure in seconds as a reading", async () => {
    expect(await saveVercelCpuFigure({ hours: "3", minutes: "38" })).toEqual({ ok: true })
    expect(prisma.serviceUsage.create).toHaveBeenCalledWith({
      data: { service: "vercel", metric: "cpuDashboard", value: 13_080, ok: true, note: "typed in from Vercel's dashboard" },
    })
  })

  it("refuses a non-developer and a bad figure", async () => {
    expect((await saveVercelCpuFigure({ hours: "x" })).ok).toBe(false)
    asMock(getServerSession).mockResolvedValue(OWNER)
    expect((await saveVercelCpuFigure({ hours: "3", minutes: "0" })).ok).toBe(false)
    expect(prisma.serviceUsage.create).not.toHaveBeenCalled()
  })
})
