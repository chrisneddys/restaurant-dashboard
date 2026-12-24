import { describe, expect, it } from "vitest"
import { shortStoreName } from "@/lib/checks/names"
import { navById } from "@/lib/counter/nav"
import { NOTIFICATION_SWITCHES, zoneWords } from "@/lib/counter/settings-words"

describe("settings words", () => {
  it("offers only the switch an email reads", () => {
    expect(NOTIFICATION_SWITCHES.map((s) => s.key)).toEqual(["invoices"])
  })
  it("names a time zone by its city, known or not", () => {
    expect(zoneWords("America/Los_Angeles")).toBe("Los Angeles time")
    expect(zoneWords("America/Argentina/Buenos_Aires")).toBe("Buenos Aires time")
  })
})

describe("one name per thing", () => {
  it("calls the food cost page Food cost", () => {
    expect(navById("cogs").label).toBe("Food cost")
  })
  it("shortens both ways a store is written, and keeps a name that is only the brand", () => {
    expect(shortStoreName("Chris N Eddys - Van Nuys")).toBe("Van Nuys")
    expect(shortStoreName("Chris N Eddy's Van Nuys")).toBe("Van Nuys")
    expect(shortStoreName("Chris N Eddys")).toBe("Chris N Eddys")
  })
})
