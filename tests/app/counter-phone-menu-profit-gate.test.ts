/**
 * The phone Menu profit page gates on owner access itself, as the desk page
 * does, instead of leaning on the loader's refusal (`loadMenuProfit` in
 * `adapters/menu-profit.ts`, which stays as the backstop). A non-owner goes to
 * the phone's Menu and no section is ever asked for.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"

const nav = vi.hoisted(() => ({ redirect: vi.fn() }))
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    nav.redirect(to)
    throw new Error(`REDIRECT ${to}`)
  },
}))
const auth = vi.hoisted(() => ({ session: null as unknown }))
vi.mock("next-auth", () => ({ getServerSession: async () => auth.session }))
vi.mock("@/lib/prisma", () => ({ prisma: {} }))
vi.mock("@/lib/auth", async (orig) => {
  const real = await orig<typeof import("@/lib/auth")>()
  // The real role rule, so each role is judged as the app judges it.
  return { authOptions: {}, hasOwnerAccess: real.hasOwnerAccess }
})
const adapter = vi.hoisted(() => ({ calls: [] as unknown[] }))
vi.mock("@/lib/counter/adapters/menu-profit", () => ({
  getMenuProfitSectionPromises: (input: unknown) => {
    adapter.calls.push(input)
    return {}
  },
}))
vi.mock("@/app/(mobile)/m/(counter)/menu-profit/counter-phone-menu-profit-client", () => ({
  CounterPhoneMenuProfitClient: () => null,
}))

import MobileMenuProfitPage from "@/app/(mobile)/m/(counter)/menu-profit/page"

const render = () => MobileMenuProfitPage({ searchParams: Promise.resolve({}) })
const as = (role: string | null | undefined) => {
  auth.session = { user: { role, accountId: "acct-A" } }
}

beforeEach(() => {
  nav.redirect.mockClear()
  adapter.calls = []
  auth.session = null
})

describe("/m/menu-profit owner gate", () => {
  it("sends a signed-out reader to login", async () => {
    await expect(render()).rejects.toThrow("REDIRECT /login")
    expect(adapter.calls).toHaveLength(0)
  })

  it("sends a non-owner to the phone Menu before any section is asked for", async () => {
    // `Role` is OWNER | DEVELOPER; a session with no role (or one this build
    // does not know) is not an owner.
    for (const role of [null, undefined, "MANAGER"]) {
      nav.redirect.mockClear()
      as(role)
      await expect(render()).rejects.toThrow("REDIRECT /m/menu")
      expect(nav.redirect).toHaveBeenCalledWith("/m/menu")
    }
    expect(adapter.calls).toHaveLength(0)
  })

  it("lets an owner and a developer through to the sections", async () => {
    for (const role of ["OWNER", "DEVELOPER"]) {
      as(role)
      await render()
    }
    expect(nav.redirect).not.toHaveBeenCalled()
    expect(adapter.calls).toHaveLength(2)
    expect(adapter.calls[0]).toMatchObject({ accountId: "acct-A" })
  })
})
