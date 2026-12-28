// Admin > People actions. Pinned: only a developer gets through; every lookup
// pairs the client's id with the caller's accountId; a fresh link switches the
// old one off; the safety rails hold; a failed email still hands back a link.

import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("next-auth", () => ({ getServerSession: vi.fn() }))
vi.mock("@/lib/auth", () => ({ authOptions: {} }))
vi.mock("@/lib/checks/email", () => ({ sendEmail: vi.fn(), escapeEmailHtml: (s: string) => s }))
vi.mock("@/lib/own-password", () => ({ checkOwnPassword: vi.fn(), OWN_PASSWORD_WAIT: "Too many tries" }))
vi.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: vi.fn(),
    user: { findFirst: vi.fn(), count: vi.fn(), update: vi.fn() },
    invite: { findFirst: vi.fn(), findMany: vi.fn(), updateMany: vi.fn(), create: vi.fn() },
  },
}))

import { getServerSession } from "next-auth"
import { prisma } from "@/lib/prisma"
import { sendEmail } from "@/lib/checks/email"
import { checkOwnPassword } from "@/lib/own-password"
import { copyInviteLink, invitePerson, removeAccess, restoreAccess, sendFreshLink, sendFreshLinks, setPersonRole, cancelInvite } from "@/lib/counter/actions/people"
import { revalidatePath } from "next/cache"

const asMock = (fn: unknown) => fn as ReturnType<typeof vi.fn>
const DEV = { user: { id: "u_dev", role: "DEVELOPER", accountId: "acc_1", name: "Vardan", email: "v@x.com" } }

beforeEach(() => {
  vi.clearAllMocks()
  process.env.NEXTAUTH_URL = "https://dash.example.com/"
  asMock(getServerSession).mockResolvedValue(DEV)
  // Array form resolves; callback form runs against the same mocks as `tx`.
  asMock(prisma.$transaction).mockImplementation((arg: unknown) =>
    typeof arg === "function" ? (arg as (tx: typeof prisma) => unknown)(prisma) : Promise.resolve([]),
  )
  asMock(prisma.user.findFirst).mockResolvedValue(null)
  asMock(prisma.user.count).mockResolvedValue(2)
  asMock(sendEmail).mockResolvedValue({ ok: true })
  asMock(checkOwnPassword).mockImplementation(async (_: string, typed: string) => (typed === "mine" ? "right" : typed === "again" ? "wait" : "wrong"))
})

describe("who may use People", () => {
  it("refuses an owner before touching the database", async () => {
    asMock(getServerSession).mockResolvedValue({ user: { ...DEV.user, role: "OWNER" } })
    const r = await invitePerson({ email: "a@b.com", role: "OWNER" })
    expect(r).toEqual({ ok: false, error: "Only a developer can change who has access" })
    expect(prisma.user.findFirst).not.toHaveBeenCalled()
  })

  it("refuses a signed-out caller", async () => {
    asMock(getServerSession).mockResolvedValue(null)
    expect((await removeAccess({ userId: "u_1" })).ok).toBe(false)
  })
})

describe("invitePerson", () => {
  it("emails a link made for that email and role, switching older links for it off", async () => {
    const r = await invitePerson({ name: "Ana Reyes", email: " Ana@Example.com ", role: "DEVELOPER", password: "mine" })
    expect(r).toEqual({ ok: true, message: "Invite emailed to Ana" })
    expect(asMock(prisma.invite.updateMany).mock.calls[0][0].where).toMatchObject({ accountId: "acc_1", email: { equals: "ana@example.com", mode: "insensitive" }, usedAt: null, revokedAt: null })
    expect(asMock(prisma.invite.create).mock.calls[0][0].data).toMatchObject({ accountId: "acc_1", email: "ana@example.com", name: "Ana Reyes", role: "DEVELOPER", createdByUserId: "u_dev" })
    const sent = asMock(sendEmail).mock.calls[0][0]
    expect(sent.to).toEqual(["ana@example.com"])
    expect(sent.text).toMatch(/https:\/\/dash\.example\.com\/signup\/[A-Za-z0-9_-]{40,}/)
  })

  it("hands back the link instead of sending when asked to copy", async () => {
    const r = await invitePerson({ email: "a@b.com", role: "OWNER", send: false })
    expect(r.ok && r.link).toMatch(/\/signup\//)
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it("still hands back the link when the email fails", async () => {
    asMock(sendEmail).mockResolvedValue({ ok: false, reason: "Email isn't set up for the dashboard yet" })
    const r = await invitePerson({ email: "a@b.com", role: "OWNER" })
    expect(r.ok).toBe(true)
    expect(r.ok && r.message).toContain("Copy the link")
    expect(r.ok && r.link).toMatch(/\/signup\//)
  })

  it("refuses someone who already has access, or an account elsewhere", async () => {
    asMock(prisma.user.findFirst).mockResolvedValueOnce({ accountId: "acc_1", removedAt: null })
    expect(await invitePerson({ email: "a@b.com", role: "OWNER" })).toEqual({ ok: false, error: "That person already has access" })
    asMock(prisma.user.findFirst).mockResolvedValueOnce({ accountId: "acc_2", removedAt: null })
    expect((await invitePerson({ email: "a@b.com", role: "OWNER" })).ok).toBe(false)
  })

  it("re-invites someone whose access was removed", async () => {
    asMock(prisma.user.findFirst).mockResolvedValueOnce({ accountId: "acc_1", removedAt: new Date() })
    expect((await invitePerson({ email: "a@b.com", role: "OWNER" })).ok).toBe(true)
  })

  it("rejects a bad email in words", async () => {
    expect(await invitePerson({ email: "nope", role: "OWNER" })).toEqual({ ok: false, error: "That email doesn't look right" })
  })
})

describe("sendFreshLink and cancelInvite", () => {
  it("only reads the invite inside the caller's account", async () => {
    asMock(prisma.invite.findFirst).mockResolvedValue(null)
    const r = await sendFreshLink({ inviteId: "inv_other" })
    expect(r.ok).toBe(false)
    expect(asMock(prisma.invite.findFirst).mock.calls[0][0].where).toEqual({ id: "inv_other", accountId: "acc_1" })
  })

  it("makes a new link with the old invite's email, name and role", async () => {
    asMock(prisma.invite.findFirst).mockResolvedValue({ email: "luis@x.com", name: "Luis", role: "OWNER", usedAt: null })
    const r = await sendFreshLink({ inviteId: "inv_1" })
    expect(r).toEqual({ ok: true, message: "Fresh link emailed to Luis. The old one no longer works" })
    expect(asMock(prisma.invite.create).mock.calls[0][0].data).toMatchObject({ email: "luis@x.com", role: "OWNER" })
  })

  it("cancels every live link for that email", async () => {
    asMock(prisma.invite.findFirst).mockResolvedValue({ email: "luis@x.com", name: "Luis" })
    expect((await cancelInvite({ inviteId: "inv_1" })).ok).toBe(true)
    expect(asMock(prisma.invite.updateMany).mock.calls[0][0].where).toMatchObject({ accountId: "acc_1", email: { equals: "luis@x.com", mode: "insensitive" } })
  })
})

describe("sendFreshLinks", () => {
  const luis = { id: "inv_1", email: "luis@x.com", name: "Luis Ortega", role: "OWNER", usedAt: null }
  const mia = { id: "inv_2", email: "mia@x.com", name: "Mia", role: "DEVELOPER", usedAt: null }

  it("refuses an owner before touching the database", async () => {
    asMock(getServerSession).mockResolvedValue({ user: { ...DEV.user, role: "OWNER" } })
    const r = await sendFreshLinks({ inviteIds: ["inv_1"] })
    expect(r).toEqual({ ok: false, error: "Only a developer can change who has access" })
    expect(prisma.invite.findMany).not.toHaveBeenCalled()
  })

  it("reads the invites inside the caller's account and refuses all if one isn't there", async () => {
    asMock(prisma.invite.findMany).mockResolvedValue([luis])
    const r = await sendFreshLinks({ inviteIds: ["inv_1", "inv_other"] })
    expect(r.ok).toBe(false)
    expect(asMock(prisma.invite.findMany).mock.calls[0][0].where).toEqual({ id: { in: ["inv_1", "inv_other"] }, accountId: "acc_1" })
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it("makes every link in one transaction, then emails them all and revalidates once", async () => {
    asMock(prisma.invite.findMany).mockResolvedValue([luis, mia])
    const r = await sendFreshLinks({ inviteIds: ["inv_1", "inv_2"], password: "mine" })
    expect(r).toMatchObject({ ok: true, message: "Fresh links emailed to 2 people. The old ones no longer work" })
    expect(prisma.$transaction).toHaveBeenCalledTimes(1)
    // Revoke-then-create per person, all in the one batch.
    expect(asMock(prisma.$transaction).mock.calls[0][0]).toHaveLength(4)
    expect(asMock(prisma.invite.updateMany).mock.calls.map((c) => c[0].where.email.equals)).toEqual(["luis@x.com", "mia@x.com"])
    expect(asMock(prisma.invite.create).mock.calls.map((c) => c[0].data)).toEqual([
      expect.objectContaining({ accountId: "acc_1", email: "luis@x.com", role: "OWNER", createdByUserId: "u_dev" }),
      expect.objectContaining({ accountId: "acc_1", email: "mia@x.com", role: "DEVELOPER", createdByUserId: "u_dev" }),
    ])
    expect(sendEmail).toHaveBeenCalledTimes(2)
    expect(asMock(revalidatePath).mock.calls).toEqual([["/dashboard/admin/people"], ["/m/admin/people"]])
    if (r.ok) expect(r.results.map((x) => [x.inviteId, x.sent])).toEqual([["inv_1", true], ["inv_2", true]])
  })

  it("reports a failed email the way the single version does, with that person's link", async () => {
    asMock(prisma.invite.findMany).mockResolvedValue([luis, mia])
    asMock(sendEmail).mockImplementation(async ({ to }: { to: string[] }) =>
      to[0] === "mia@x.com" ? { ok: false, reason: "Email isn't set up" } : { ok: true },
    )
    const r = await sendFreshLinks({ inviteIds: ["inv_1", "inv_2"], password: "mine" })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.message).toBe("Fresh links emailed to 1 person. Email isn't set up. Copy the link and text it to Mia")
    expect(r.link).toMatch(/^https:\/\/dash\.example\.com\/signup\//)
    expect(r.results.find((x) => x.inviteId === "inv_2")).toMatchObject({ sent: false, reason: "Email isn't set up", link: r.link })
  })

  it("leaves out someone who already signed up, and says so", async () => {
    asMock(prisma.invite.findMany).mockResolvedValue([luis, { ...mia, usedAt: new Date() }])
    const r = await sendFreshLinks({ inviteIds: ["inv_1", "inv_2"] })
    expect(r).toMatchObject({ ok: true, message: "Fresh link emailed to Luis. The old one no longer works. Mia already signed up" })
    expect(prisma.invite.create).toHaveBeenCalledTimes(1)
  })
})

describe("cancelInvite on an old link with no email", () => {
  it("switches off only that link", async () => {
    asMock(prisma.invite.findFirst).mockResolvedValue({ email: null, name: null })
    expect((await cancelInvite({ inviteId: "inv_old" })).ok).toBe(true)
    expect(asMock(prisma.invite.updateMany).mock.calls[0][0].where).toEqual({
      id: "inv_old",
      accountId: "acc_1",
      usedAt: null,
      revokedAt: null,
    })
  })
})

describe("removeAccess, restoreAccess, setPersonRole", () => {
  it("removes an owner and switches their open links off", async () => {
    asMock(prisma.user.findFirst).mockResolvedValue({ id: "u_sam", name: "Sam", email: "sam@x.com", role: "OWNER", removedAt: null })
    const r = await removeAccess({ userId: "u_sam" })
    expect(r).toEqual({ ok: true, message: "Sam's access removed. They're signed out" })
    expect(asMock(prisma.user.findFirst).mock.calls[0][0].where).toEqual({ id: "u_sam", accountId: "acc_1" })
    expect(asMock(prisma.user.update).mock.calls[0][0]).toMatchObject({ where: { id: "u_sam" }, data: { removedAt: expect.any(Date) } })
  })

  it("will not remove the caller", async () => {
    asMock(prisma.user.findFirst).mockResolvedValue({ id: "u_dev", name: "V", email: "v@x.com", role: "DEVELOPER", removedAt: null })
    expect((await removeAccess({ userId: "u_dev" })).ok).toBe(false)
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it("gives access back", async () => {
    asMock(prisma.user.findFirst).mockResolvedValue({ id: "u_sam", name: "Sam", email: "sam@x.com", removedAt: new Date() })
    expect(await restoreAccess({ userId: "u_sam" })).toEqual({ ok: true, message: "Sam has access again" })
    expect(asMock(prisma.user.update).mock.calls[0][0].data).toEqual({ removedAt: null, passwordChangedAt: expect.any(Date) })
    // A link sent while they were out stops working once they're back.
    expect(asMock(prisma.invite.updateMany).mock.calls[0][0].where).toMatchObject({
      accountId: "acc_1",
      email: { equals: "sam@x.com", mode: "insensitive" },
      usedAt: null,
      revokedAt: null,
    })
  })

  it("refuses a removal that would leave no developer once the change is in (two at once)", async () => {
    asMock(prisma.user.findFirst).mockResolvedValue({ id: "u_d2", name: "D", email: "d@x.com", role: "DEVELOPER", removedAt: null })
    // The pre-check sees two developers; by the time the change lands the other one is gone too.
    asMock(prisma.user.count).mockResolvedValueOnce(2).mockResolvedValueOnce(0)
    const r = await removeAccess({ userId: "u_d2" })
    expect(r).toEqual({ ok: false, error: "They're the last developer. Make someone else a developer first" })
    const opts = asMock(prisma.$transaction).mock.calls[0][1]
    expect(opts).toEqual({ isolationLevel: "Serializable" })
  })

  it("won't demote the last developer", async () => {
    asMock(prisma.user.findFirst).mockResolvedValue({ id: "u_d2", name: "D", email: "d@x.com", role: "DEVELOPER" })
    asMock(prisma.user.count).mockResolvedValue(1)
    expect((await setPersonRole({ userId: "u_d2", role: "OWNER" })).ok).toBe(false)
    expect(prisma.user.update).not.toHaveBeenCalled()
  })
})

describe("developer access takes the caller's own password again", () => {
  const live = { token: "tok", expiresAt: new Date(Date.now() + 86_400_000), email: "mia@x.com", name: "Mia", role: "DEVELOPER", usedAt: null }
  const owner = { id: "u_sam", name: "Sam", email: "sam@x.com", role: "OWNER", removedAt: null }
  const paths: Array<[string, (password?: string) => Promise<{ ok: boolean }>]> = [
    ["invitePerson", (password) => invitePerson({ email: "mia@x.com", role: "DEVELOPER", password })],
    ["sendFreshLink", (password) => sendFreshLink({ inviteId: "inv_2", password })],
    ["sendFreshLinks", (password) => sendFreshLinks({ inviteIds: ["inv_2"], password })],
    ["copyInviteLink", (password) => copyInviteLink({ inviteId: "inv_2", password })],
    ["restoreAccess", (password) => restoreAccess({ userId: "u_gone", password })],
    ["setPersonRole", (password) => setPersonRole({ userId: "u_sam", role: "DEVELOPER", password })],
  ]
  beforeEach(() => {
    asMock(prisma.invite.findFirst).mockResolvedValue(live)
    asMock(prisma.invite.findMany).mockResolvedValue([{ ...live, id: "inv_2" }])
    asMock(prisma.user.findFirst).mockImplementation(async (a: { where: { id?: string } }) => (a.where.id === "u_sam" ? owner : a.where.id === "u_gone" ? { ...owner, id: "u_gone", role: "DEVELOPER", removedAt: new Date() } : null))
  })

  it.each(paths)("%s: refused without it or with a wrong one, and nothing is made or shown", async (_name, run) => {
    for (const typed of [undefined, "", "nope"]) expect(await run(typed)).toMatchObject({ ok: false, needsPassword: true })
    const waiting = await run("again")
    expect(waiting).toEqual({ ok: false, error: "Too many tries" })
    expect(prisma.invite.create).not.toHaveBeenCalled()
    expect(prisma.user.update).not.toHaveBeenCalled()
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it.each(paths)("%s: goes through with it", async (_name, run) => {
    expect((await run("mine")).ok).toBe(true)
    expect(asMock(checkOwnPassword).mock.calls[0]).toEqual(["u_dev", "mine"])
  })

  it("owner links and demotions never ask", async () => {
    expect((await invitePerson({ email: "a@b.com", role: "OWNER" })).ok).toBe(true)
    asMock(prisma.user.findFirst).mockResolvedValue({ ...owner, role: "DEVELOPER" })
    expect((await setPersonRole({ userId: "u_sam", role: "OWNER" })).ok).toBe(true)
    expect(checkOwnPassword).not.toHaveBeenCalled()
  })

  it.each([
    ["removed", () => removeAccess({ userId: "u_sam" })],
    ["made an owner", () => setPersonRole({ userId: "u_sam", role: "OWNER" })],
  ])("switches off the unused developer links of someone %s", async (_name, run) => {
    asMock(prisma.user.findFirst).mockResolvedValue({ ...owner, role: "DEVELOPER" })
    expect((await run()).ok).toBe(true)
    expect(asMock(prisma.invite.updateMany).mock.calls.map((c) => c[0].where)).toContainEqual({
      accountId: "acc_1", createdByUserId: "u_sam", role: "DEVELOPER", usedAt: null, revokedAt: null,
    })
  })
})
