import { redirect } from "next/navigation"
import { describe, expect, it, vi } from "vitest"
import { NOT_SENT, safely } from "@/lib/counter/safely"

describe("safely (#463)", () => {
  it("passes on what the action answered", async () => {
    expect(await safely(async () => ({ ok: true, id: "a" }))).toEqual({ ok: true, id: "a" })
    expect(await safely(async () => ({ ok: false, error: "Taken" }))).toEqual({ ok: false, error: "Taken" })
  })

  it("answers for a call that never arrived, so the form stays", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    expect(await safely(() => Promise.reject<{ ok: true }>(new TypeError("Failed to fetch")))).toEqual({ ok: false, error: NOT_SENT })
    warn.mockRestore()
  })

  it("lets a redirect go on its way", async () => {
    await expect(safely(async (): Promise<{ ok: true }> => redirect("/dashboard"))).rejects.toThrow("NEXT_REDIRECT")
  })
})
