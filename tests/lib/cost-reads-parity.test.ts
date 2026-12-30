// The food cost job reads bills, prices and conversions once per run
// (`loadCostReads`) instead of asking the database for one ingredient at a
// time. The figures must not move: for every ingredient, day and store the
// two ways of reading give the identical cost.
import { beforeEach, describe, expect, it, vi } from "vitest"
import { buildFixture, makeFakePrisma, type FakeDb } from "./canonical-cost-fixture"

let db: FakeDb = buildFixture()
let fake = makeFakePrisma(db)
vi.mock("@/lib/prisma", () => ({
  get prisma() {
    return fake.prisma
  },
}))
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }))

import { getCanonicalIngredientCost, loadCostReads } from "@/lib/canonical-ingredients"

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`)
const DAYS = ["2026-08-31", "2026-09-01", "2026-09-08", "2026-09-12", "2026-09-15", "2026-09-20", "2026-09-26"].map(day)
/** Two stores that buy, and one with no bill of its own. */
const STORES = ["st_a1", "st_a2", "st_new"]

beforeEach(() => {
  db = buildFixture()
  // A price typed on Sep 10: days before it keep what the bills gave.
  const typed = db.canonicals.find((c) => c.id === "ci_manual_prov")!
  typed.costUpdatedAt = day("2026-09-10")
  fake = makeFakePrisma(db)
})

describe("loadCostReads", () => {
  it("prices every ingredient, day and store exactly as one read at a time does", async () => {
    const seen = { priced: 0, none: 0, spike: 0, manual: 0 }
    const { value: reads, rounds } = await fake.pump(() => loadCostReads("acct_a", DAYS.at(-1)!))
    expect(rounds).toBe(2)

    for (const c of db.canonicals.filter((x) => x.accountId === "acct_a")) {
      for (const asOf of DAYS) {
        for (const storeId of STORES) {
          const { value: one } = await fake.pump(() => getCanonicalIngredientCost(c.id, asOf, { storeId }))
          const { value: once, log } = await fake.pump(() => getCanonicalIngredientCost(c.id, asOf, { storeId, reads }))
          expect(once, `${c.id} ${asOf.toISOString()} ${storeId}`).toEqual(one)
          expect(log).toEqual([])
          seen[one ? "priced" : "none"]++
          if (one?.costGuardTriggered) seen.spike++
          if (one?.source === "manual") seen.manual++
        }
      }
    }
    // The fixture really walks each path, so "equal" is not equal nothing.
    for (const n of Object.values(seen)) expect(n).toBeGreaterThan(0)
    const alias = (storeId: string) => getCanonicalIngredientCost("ci_alias_only", DAYS[3], { storeId, reads })
    expect((await alias("st_a1"))?.unitCost).toBe(1)
  })

  it("refuses a day it did not read bills for", async () => {
    const { value: reads } = await fake.pump(() => loadCostReads("acct_a", day("2026-09-08")))
    await expect(getCanonicalIngredientCost("ci_beef", day("2026-09-09"), { reads })).rejects.toThrow("priced through 2026-09-08")
    await expect(getCanonicalIngredientCost("ci_beef", undefined, { reads })).rejects.toThrow("priced through")
  })
})
