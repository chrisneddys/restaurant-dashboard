import { describe, it, expect, vi, beforeEach } from "vitest"
import { clearVoiceVocabularyCache, loadVoiceVocabulary, type VocabularyDb } from "@/lib/chat/voice/vocabulary"

type Args = { where: { accountId?: string; isActive?: boolean; store?: unknown; isModifier?: boolean } }
function db(overrides: Partial<{ stores: () => Promise<unknown>; items: () => Promise<unknown> }> = {}) {
  const stores = overrides.stores ?? (async () => [{ name: "Hollywood" }, { name: "Chris N Eddys - Glendale" }])
  const items = overrides.items ?? (async () => [{ itemName: "Carne Asada Burrito" }])
  const vendors = vi.fn((_args: Args) => Promise.resolve([{ vendorName: "SYSCO LOS ANGELES" }]))
  const findMany = vi.fn((_args: Args) => stores())
  const groupBy = vi.fn((_args: Args) => items())
  return { d: { store: { findMany }, invoice: { groupBy: vendors }, otterMenuItem: { groupBy } } as unknown as VocabularyDb, findMany, groupBy, vendors }
}

beforeEach(() => clearVoiceVocabularyCache())

describe("loadVoiceVocabulary", () => {
  it("scopes both queries to the account and caches the result", async () => {
    const { d, findMany, groupBy, vendors } = db()
    expect(await loadVoiceVocabulary(d, "acct-A")).toEqual(["Hollywood", "Glendale", "Sysco", "Carne Asada Burrito"])
    expect(findMany.mock.calls[0][0].where).toEqual({ accountId: "acct-A", isActive: true })
    const g = groupBy.mock.calls[0][0]
    expect(g.where.store).toEqual({ accountId: "acct-A" })
    expect(vendors.mock.calls[0][0].where.accountId).toBe("acct-A")
    expect(g.where.isModifier).toBe(false)
    await loadVoiceVocabulary(d, "acct-A")
    expect(findMany).toHaveBeenCalledTimes(1)
  })

  it("never serves one account's names to another", async () => {
    const { d, findMany } = db()
    await loadVoiceVocabulary(d, "acct-A")
    await loadVoiceVocabulary(d, "acct-B")
    expect(findMany).toHaveBeenCalledTimes(2)
    expect(findMany.mock.calls[1][0].where.accountId).toBe("acct-B")
  })

  it("returns what it could read on failure and does not cache it", async () => {
    const { d, findMany } = db({ items: async () => Promise.reject(new Error("timeout")) })
    expect(await loadVoiceVocabulary(d, "acct-A")).toEqual(["Hollywood", "Glendale", "Sysco"])
    await loadVoiceVocabulary(d, "acct-A")
    expect(findMany).toHaveBeenCalledTimes(2)
  })
})
