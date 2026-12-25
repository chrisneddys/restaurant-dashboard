import { describe, expect, it, vi } from "vitest"

vi.mock("@/lib/counter/actions/alert", () => ({}))

import { clearQuestion } from "@/lib/counter/use-clear-alerts"

describe("clearQuestion", () => {
  it("says which stores the clear reaches", () => {
    expect(clearQuestion(12, 0, null)).toBe("Clear 12 at every store?")
    expect(clearQuestion(12, 3, "s1")).toBe("Clear 12 at this store, including 3 serious?")
  })
})
