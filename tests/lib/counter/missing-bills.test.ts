import { describe, expect, it } from "vitest"
import { isSupplyItem, missingBills, type BilledItem } from "@/lib/counter/missing-bills"

const day = (iso: string) => Date.parse(`${iso}T00:00:00.000Z`)
const today = day("2026-12-28")
const back = (n: number) => today - n * 86_400_000
const bought = (item: string, agos: number[], over: Partial<BilledItem> = {}): BilledItem[] =>
  agos.map((n) => ({ storeId: "hw", item, vendor: "Premier Meats", day: back(n), ...over }))
const find = (billed: BilledItem[], closed: string[] = []) => missingBills({ billed, closed: new Set(closed), today })

describe("missingBills", () => {
  const usual = [13, 17, 21, 25, 29, 33]

  it("speaks up once the wait is longer than any before it, and says the usual one", () => {
    expect(find(bought("Ground beef", usual))).toEqual([{ storeId: "hw", vendor: "Premier Meats", items: [{ name: "Ground beef", since: 13, every: 4 }] }])
  })

  it("stays quiet when it has waited that long before, on time, on few bills, or when it stopped a month ago", () => {
    expect(find(bought("Ground beef", [13, 26, 30, 34, 38, 42]))).toEqual([])
    expect(find(bought("Ground beef", [4, 8, 12, 16, 20, 24]))).toEqual([])
    expect(find(bought("Ground beef", usual.slice(1)))).toEqual([])
    expect(find(bought("Ground beef", usual.map((n) => n + 20)))).toEqual([])
  })

  it("counts another vendor's bill for the same item, and keeps stores apart", () => {
    expect(find([...bought("Tomatoes", usual), ...bought("Tomatoes", [2], { vendor: "Vitco" })])).toEqual([])
    expect(find([...bought("Tomatoes", usual), ...bought("Tomatoes", [2], { storeId: "vn" })])).toHaveLength(1)
  })

  it("does not count days the store was closed", () => {
    const closed = Array.from({ length: 10 }, (_, i) => `hw|${new Date(back(i + 1)).toISOString().slice(0, 10)}`)
    expect(find(bought("Ground beef", usual), closed)).toEqual([])
  })

  it("puts one vendor's items on one row, longest wait first", () => {
    const [row, ...rest] = find([...bought("Butter", usual.map((n) => n - 2)), ...bought("Ground beef", usual)])
    expect(rest).toEqual([])
    expect(row.items.map((i) => i.name)).toEqual(["Ground beef", "Butter"])
  })
})

it("tells supplies from food by category", () => {
  expect(["Paper/Supplies", "Cleaning", "Meat", null].map(isSupplyItem)).toEqual([true, true, false, false])
})
