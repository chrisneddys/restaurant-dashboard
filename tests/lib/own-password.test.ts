// Typing your own password again: one count per person, every try counted first.
import bcrypt from "bcryptjs"
import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("server-only", () => ({}))
vi.mock("@/lib/prisma", () => ({ prisma: { user: { findUnique: vi.fn() } } }))
vi.mock("@/lib/rate-limit", () => ({ chargeAttemptKey: vi.fn(), clearAttemptKey: vi.fn() }))

import { checkOwnPassword, OWN_PASSWORD_LIMIT, ownPasswordKey } from "@/lib/own-password"
import { prisma } from "@/lib/prisma"
import { chargeAttemptKey, clearAttemptKey } from "@/lib/rate-limit"

const m = (f: unknown) => f as ReturnType<typeof vi.fn>
const hash = bcrypt.hashSync("mine", 4)

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, "warn").mockImplementation(() => {})
  m(chargeAttemptKey).mockResolvedValue("allowed")
  m(prisma.user.findUnique).mockResolvedValue({ password: hash, removedAt: null })
})

describe("checkOwnPassword", () => {
  it("counts the try, then clears the count when it is right", async () => {
    expect(await checkOwnPassword("u1", "mine")).toBe("right")
    expect(chargeAttemptKey).toHaveBeenCalledWith(ownPasswordKey("u1"), OWN_PASSWORD_LIMIT)
    expect(clearAttemptKey).toHaveBeenCalledWith(ownPasswordKey("u1"))
  })

  it("keeps the count when it is wrong", async () => {
    expect(await checkOwnPassword("u1", "nope")).toBe("wrong")
    expect(clearAttemptKey).not.toHaveBeenCalled()
  })

  it.each(["over", "unavailable"])("reads no password when the count says %s", async (answer) => {
    m(chargeAttemptKey).mockResolvedValue(answer)
    expect(await checkOwnPassword("u1", "mine")).toBe("wait")
    expect(prisma.user.findUnique).not.toHaveBeenCalled()
  })

  it("is wrong for someone whose access was removed", async () => {
    m(prisma.user.findUnique).mockResolvedValue({ password: hash, removedAt: new Date() })
    expect(await checkOwnPassword("u1", "mine")).toBe("wrong")
  })
})
