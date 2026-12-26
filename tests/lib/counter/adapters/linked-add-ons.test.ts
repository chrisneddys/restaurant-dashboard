import { beforeEach, describe, expect, it, vi } from "vitest"

const raw = vi.hoisted(() => vi.fn())
vi.mock("@/lib/prisma", () => ({ prisma: { $queryRaw: raw } }))
import { linkedAddOnNames } from "@/lib/counter/adapters/linked-add-ons"

const mapped = [{ skuId: "k1", otterSubItemName: "Add Pickle" }]
beforeEach(() => raw.mockReset())

describe("linkedAddOnNames", () => {
  it("counts another spelling sold under the same code as having the recipe", async () => {
    raw.mockResolvedValue([{ name: "Add Pickles" }])
    expect(await linkedAddOnNames(mapped, ["Add Pickle", "Add Pickles", "Light Salt"])).toEqual(["Add Pickle", "Add Pickles"])
    // Only the names no mapping carries, and only the mapped codes, are asked about.
    expect(raw.mock.calls[0].slice(1)).toEqual([["Add Pickles", "Light Salt"], ["k1"]])
  })

  it("asks nothing when every name is already mapped, or nothing is", async () => {
    await linkedAddOnNames(mapped, ["Add Pickle"])
    expect(await linkedAddOnNames([], ["Light Salt"])).toEqual([])
    expect(raw).not.toHaveBeenCalled()
  })
})
