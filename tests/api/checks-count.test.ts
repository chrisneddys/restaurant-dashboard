import { beforeEach, describe, expect, it, vi } from "vitest"

/**
 * The crew inventory count's four routes. What they must hold:
 * - only a PIN the owner switched on for inventory gets a pass, and what
 *   comes back is blind: no expected amount, last count, cost or totals;
 * - a pass is good for its own store and for counting only (a daily-check
 *   pass does not open the count, and the reverse);
 * - a save and a finish reach a count only through the pass's store.
 */

const db = vi.hoisted(() => ({
  crewMember: { findFirst: vi.fn(), findMany: vi.fn() },
  store: { findFirst: vi.fn() },
  alert: { createMany: vi.fn() },
  errorEvent: { create: vi.fn() },
}))
vi.mock("@/lib/prisma", () => ({ prisma: db }))

const crew = vi.hoisted(() => ({ findStoreByCode: vi.fn() }))
vi.mock("@/lib/checks/crew", () => crew)

const core = vi.hoisted(() => ({
  openCount: vi.fn(),
  saveCountStop: vi.fn(),
  closeCount: vi.fn(),
  changeSentCount: vi.fn(),
  fileCount: vi.fn(),
  CHANGE_CLOSED: "This inventory can no longer be changed. A new week has started.",
  STALE_OPEN_DAYS: 7,
  COUNT_CLOSED: "This inventory is already finished",
  COUNT_MOVED: "Someone else just changed this item. This is what it has now. Yours was not saved.",
  WEEK_DONE: "This week's inventory for this store is already in. The next one opens Monday.",
  countDoneThisWeek: vi.fn(),
}))
vi.mock("@/lib/inventory/count-core", () => core)

const loadCrewCount = vi.hoisted(() => vi.fn())
vi.mock("@/lib/checks/count", async (orig) => ({
  ...(await orig<typeof import("@/lib/checks/count")>()),
  loadCrewCount,
}))
vi.mock("@/lib/counter/adapters/count", () => ({ countItems: vi.fn() }))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))

process.env.CHECKS_SECRET = "test-secret"

import { NextRequest } from "next/server"
import { POST as pin } from "@/app/api/checks/[code]/count/pin/route"
import { POST as state } from "@/app/api/checks/[code]/count/state/route"
import { POST as save } from "@/app/api/checks/[code]/count/save/route"
import { POST as finish } from "@/app/api/checks/[code]/count/finish/route"
import { POST as change } from "@/app/api/checks/[code]/count/change/route"
import { POST as week } from "@/app/api/checks/[code]/count/week/route"
import { issueCrewPass } from "@/lib/checks/crew-session"
import { COUNT_PASS_KIND } from "@/lib/checks/count"

let n = 0
let store = { id: "s0", name: "Van Nuys", accountId: "acc1" }
const ctx = { params: Promise.resolve({ code: "van-nuys" }) }

function req(path: string, body: unknown, ip = `10.9.${n}.1`) {
  return new NextRequest(`https://x.test/api/checks/van-nuys/count/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": ip },
    body: JSON.stringify(body),
  })
}
const countPass = (storeId = store.id) =>
  issueCrewPass({ storeId, crewMemberId: "c1", kind: COUNT_PASS_KIND, day: "2026-12-06" })

/** PIN 4829 may count; PIN 1111 is a real crew PIN that may not. */
const people: Record<string, { id: string; firstName: string; lastName: string; canCount: boolean }> = {
  "4829": { id: "c1", firstName: "Ana", lastName: "Lopez", canCount: true },
  "1111": { id: "c2", firstName: "Luis", lastName: "Diaz", canCount: false },
}

beforeEach(() => {
  vi.clearAllMocks()
  n += 1
  store = { id: `s${n}`, name: "Van Nuys", accountId: "acc1" }
  crew.findStoreByCode.mockResolvedValue(store)
  db.crewMember.findFirst.mockImplementation(
    async ({ where }: { where: { pin?: string; id?: string; canCount?: boolean; storeId: string } }) => {
      if (where.storeId !== store.id) return null
      if (where.pin) {
        const p = people[where.pin]
        return p && (where.canCount === undefined || p.canCount === where.canCount) ? p : null
      }
      const p = Object.values(people).find((x) => x.id === where.id)
      return p && (where.canCount === undefined || p.canCount === where.canCount) ? p : null
    },
  )
  db.store.findFirst.mockResolvedValue({ ownerId: "owner1" })
  db.crewMember.findMany.mockResolvedValue([])
  db.alert.createMany.mockResolvedValue({ count: 1 })
  db.errorEvent.create.mockResolvedValue({})
  loadCrewCount.mockResolvedValue({ storeName: "Van Nuys", countId: null, items: [] })
  core.openCount.mockResolvedValue({ id: "count1", created: true })
  core.saveCountStop.mockResolvedValue({ ok: true })
  core.closeCount.mockResolvedValue({ ok: true, id: "count1" })
})

describe("POST count/pin", () => {
  it("gives a count pass and the list to a PIN switched on for inventory", async () => {
    const res = await pin(req("pin", { pin: "4829" }), ctx)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.firstName).toBe("Ana")
    expect(body.view).toEqual({ storeName: "Van Nuys", countId: null, items: [] })
    // The pass it hands back opens the count's other routes.
    expect((await state(req("state", { pass: body.pass }), ctx)).status).toBe(200)
  })

  it("tells a manager which other stores the same PIN opens, and nobody else", async () => {
    db.crewMember.findMany.mockResolvedValue([
      { store: { name: "Glendale", checkCode: "glendale-abc123" } },
      { store: { name: "Hollywood", checkCode: "hollywood-xyz789" } },
    ])
    const res = await pin(req("pin", { pin: "4829" }), ctx)
    expect((await res.json()).otherStores).toEqual([
      { code: "glendale-abc123", name: "Glendale" },
      { code: "hollywood-xyz789", name: "Hollywood" },
    ])
    // Same person, same PIN, switched on, another active store of this account only.
    expect(db.crewMember.findMany.mock.calls[0][0].where).toEqual({
      pin: "4829",
      active: true,
      canCount: true,
      firstName: "Ana",
      lastName: "Lopez",
      storeId: { not: store.id },
      store: { accountId: "acc1", isActive: true, checkCode: { not: null } },
    })
    // A wrong PIN never reaches that lookup.
    db.crewMember.findMany.mockClear()
    await pin(req("pin", { pin: "0000" }), ctx)
    expect(db.crewMember.findMany).not.toHaveBeenCalled()
  })

  it("answers a crew PIN that is not switched on exactly like a wrong PIN", async () => {
    const off = await pin(req("pin", { pin: "1111" }), ctx)
    const wrong = await pin(req("pin", { pin: "0000" }), ctx)
    expect(off.status).toBe(401)
    expect(await off.json()).toEqual(await wrong.json())
    expect(loadCrewCount).not.toHaveBeenCalled()
    // The lookup itself only finds people switched on for inventory.
    expect(db.crewMember.findFirst.mock.calls[0][0].where).toMatchObject({ canCount: true, active: true })
  })

  it("paces a real PIN that cannot count like any other wrong PIN", async () => {
    const ip = `10.8.${n}.1`
    const dev = "00000000-0000-4000-8000-0000000000aa"
    const call = () =>
      pin(
        new NextRequest("https://x.test/api/checks/van-nuys/count/pin", {
          method: "POST",
          headers: { "content-type": "application/json", "x-forwarded-for": ip, cookie: `crew_dev=${dev}` },
          body: JSON.stringify({ pin: "1111" }),
        }),
        ctx,
      )
    for (let i = 0; i < 5; i++) expect((await call()).status).toBe(401)
    expect((await call()).status).toBe(429)
  })

  it("refuses a wrong PIN and a malformed one", async () => {
    expect((await pin(req("pin", { pin: "0000" }), ctx)).status).toBe(401)
    expect((await pin(req("pin", { pin: "12" }), ctx)).status).toBe(400)
  })

  it("is a dead link when the store's code is not in use", async () => {
    crew.findStoreByCode.mockResolvedValue(null)
    expect((await pin(req("pin", { pin: "4829" }), ctx)).status).toBe(404)
  })
})

describe("a pass is for one store and for counting only", () => {
  const body = (pass: string) => ({ pass, countItemId: "ci1", values: [2, 0.5] })

  it("refuses a daily-check pass", async () => {
    const checkPass = issueCrewPass({ storeId: store.id, crewMemberId: "c1", kind: "MORNING", day: "2026-12-06" })
    expect((await save(req("save", body(checkPass)), ctx)).status).toBe(401)
    expect((await state(req("state", { pass: checkPass }), ctx)).status).toBe(401)
    expect((await finish(req("finish", { pass: checkPass, countId: "count1" }), ctx)).status).toBe(401)
    expect(core.saveCountStop).not.toHaveBeenCalled()
    expect(core.closeCount).not.toHaveBeenCalled()
  })

  it("refuses another store's count pass", async () => {
    expect((await save(req("save", body(countPass("other-store"))), ctx)).status).toBe(401)
    expect(core.openCount).not.toHaveBeenCalled()
  })

  it("refuses a pass once the owner switches the person off for inventory", async () => {
    const pass = countPass()
    people["4829"].canCount = false
    try {
      expect((await save(req("save", body(pass)), ctx)).status).toBe(401)
    } finally {
      people["4829"].canCount = true
    }
  })

  it("refuses a forged or missing pass", async () => {
    expect((await save(req("save", body(`${countPass()}x`)), ctx)).status).toBe(401)
    expect((await save(req("save", { countItemId: "ci1", values: [1] }), ctx)).status).toBe(400)
  })
})

describe("POST count/save and count/finish", () => {
  it("opens the count under the owner and the crew member, then saves inside this store", async () => {
    const res = await save(req("save", { pass: countPass(), countItemId: "ci1", values: [2, 0.5] }), ctx)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, countId: "count1" })
    expect(core.openCount).toHaveBeenCalledWith({ storeId: store.id, accountId: "acc1", userId: "owner1", crewMemberId: "c1", choice: null })
    expect(core.saveCountStop).toHaveBeenCalledWith(
      { accountId: "acc1", storeId: store.id },
      { countId: "count1", countItemId: "ci1", values: [2, 0.5] },
    )
  })

  it("saves into the count the phone already holds, and opens nothing", async () => {
    const res = await save(req("save", { pass: countPass(), countId: "count7", countItemId: "ci1", values: [1] }), ctx)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, countId: "count7" })
    expect(core.openCount).not.toHaveBeenCalled()
    expect(core.saveCountStop.mock.calls[0][1]).toMatchObject({ countId: "count7" })
  })

  it("does not start a new count when the one the phone holds was already sent", async () => {
    core.saveCountStop.mockResolvedValue({ ok: false, error: "This inventory is already finished" })
    const res = await save(req("save", { pass: countPass(), countId: "count7", countItemId: "ci1", values: [1] }), ctx)
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ closed: true })
    expect(core.openCount).not.toHaveBeenCalled()
  })

  it("refuses to open a count when this week's is already in", async () => {
    core.openCount.mockResolvedValue({ weekDone: true })
    const res = await save(req("save", { pass: countPass(), countItemId: "ci1", values: [1] }), ctx)
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ weekDone: true })
    expect(core.saveCountStop).not.toHaveBeenCalled()
  })

  it("passes a refusal from the count back in words", async () => {
    core.saveCountStop.mockResolvedValue({ ok: false, error: "That item isn't on your inventory list" })
    const res = await save(req("save", { pass: countPass(), countItemId: "nope", values: [1] }), ctx)
    expect(res.status).toBe(409)
    expect((await res.json()).error).toBe("That item isn't on your inventory list")
  })

  it("rejects negative and oversized numbers before anything is opened", async () => {
    expect((await save(req("save", { pass: countPass(), countItemId: "ci1", values: [-1] }), ctx)).status).toBe(400)
    expect((await save(req("save", { pass: countPass(), countItemId: "ci1", values: [1, 2, 3, 4, 5, 6] }), ctx)).status).toBe(400)
    expect(core.openCount).not.toHaveBeenCalled()
  })

  it("carries what the phone saw, and an undo to not counted, through to the save", async () => {
    await save(req("save", { pass: countPass(), countId: "count7", countItemId: "ci1", values: [3, 4], was: [2, 4] }), ctx)
    expect(core.saveCountStop.mock.calls[0][1]).toEqual({ countId: "count7", countItemId: "ci1", values: [3, 4], was: [2, 4] })
    await save(req("save", { pass: countPass(), countId: "count7", countItemId: "ci1", values: null, was: [3, 4] }), ctx)
    expect(core.saveCountStop.mock.calls[1][1]).toEqual({ countId: "count7", countItemId: "ci1", values: null, was: [3, 4] })
    // "It was not counted" is said with null, and is not the same as saying nothing.
    await save(req("save", { pass: countPass(), countId: "count7", countItemId: "ci1", values: [1], was: null }), ctx)
    expect(core.saveCountStop.mock.calls[2][1]).toEqual({ countId: "count7", countItemId: "ci1", values: [1], was: null })
  })

  it("carries the name of the tap through, and takes none that could not be one", async () => {
    await save(req("save", { pass: countPass(), countId: "count7", countItemId: "ci1", values: [3, 4], was: [2, 4], requestId: "req-aaaa-1" }), ctx)
    expect(core.saveCountStop.mock.calls[0][1]).toEqual({ countId: "count7", countItemId: "ci1", values: [3, 4], was: [2, 4], requestId: "req-aaaa-1" })
    expect((await save(req("save", { pass: countPass(), countId: "count7", countItemId: "ci1", values: [3, 4], was: [2, 4], requestId: "x" }), ctx)).status).toBe(400)
    expect((await save(req("save", { pass: countPass(), countId: "count7", countItemId: "ci1", values: [3, 4], was: [2, 4], requestId: "x".repeat(65) }), ctx)).status).toBe(400)
    expect(core.saveCountStop).toHaveBeenCalledTimes(1)
  })

  it("says so when someone else changed the item in between", async () => {
    core.saveCountStop.mockResolvedValue({ ok: false, error: core.COUNT_MOVED })
    const res = await save(req("save", { pass: countPass(), countId: "count7", countItemId: "ci1", values: [3, 4], was: [2, 4] }), ctx)
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ moved: true, closed: false })
  })

  it("finishes only a count at the pass's own store", async () => {
    const res = await finish(req("finish", { pass: countPass(), countId: "count1" }), ctx)
    expect(res.status).toBe(200)
    expect(core.closeCount).toHaveBeenCalledWith({ accountId: "acc1", storeId: store.id }, "count1")
  })
})

describe("POST count/change", () => {
  const body = (over: Record<string, unknown> = {}) => ({ pass: countPass(), countId: "done1", countItemId: "ci1", values: [4, 1], was: [2, 1], why: "more", ...over })

  beforeEach(() => {
    core.changeSentCount.mockResolvedValue({ ok: true, id: "done1" })
  })

  it("changes the sent count through the pass's own store, under the crew member's name", async () => {
    const res = await change(req("change", body()), ctx)
    expect(res.status).toBe(200)
    expect(core.changeSentCount).toHaveBeenCalledWith(
      { accountId: "acc1", storeId: store.id },
      { name: "Ana L.", crewMemberId: "c1" },
      { countId: "done1", countItemId: "ci1", values: [4, 1], was: [2, 1], why: "more" },
    )
    // It changes a count; it never opens or finishes one.
    expect(core.openCount).not.toHaveBeenCalled()
    expect(core.closeCount).not.toHaveBeenCalled()
  })

  it("needs a count pass for this store: no pass, a daily-check pass and another store's pass are refused", async () => {
    const daily = issueCrewPass({ storeId: store.id, crewMemberId: "c1", kind: "MORNING", day: "2026-12-06" })
    for (const pass of ["nope", daily, countPass("other-store")]) {
      expect((await change(req("change", body({ pass })), ctx)).status).toBe(401)
    }
    expect(core.changeSentCount).not.toHaveBeenCalled()
  })

  it("carries the name of the tap through to the change", async () => {
    await change(req("change", body({ requestId: "req-bbbb-2" })), ctx)
    expect(core.changeSentCount.mock.calls[0][2]).toEqual({ countId: "done1", countItemId: "ci1", values: [4, 1], was: [2, 1], why: "more", requestId: "req-bbbb-2" })
  })

  it("needs a reason, and takes only the two", async () => {
    expect((await change(req("change", body({ why: undefined })), ctx)).status).toBe(400)
    expect((await change(req("change", body({ why: "because" })), ctx)).status).toBe(400)
    expect((await change(req("change", body({ values: [-1] })), ctx)).status).toBe(400)
    expect(core.changeSentCount).not.toHaveBeenCalled()
    expect((await change(req("change", body({ why: "wrong", was: null })), ctx)).status).toBe(200)
  })

  it("says so when the week has turned over, and when someone else changed it first", async () => {
    core.changeSentCount.mockResolvedValue({ ok: false, error: core.CHANGE_CLOSED })
    const late = await change(req("change", body()), ctx)
    expect(late.status).toBe(409)
    expect(await late.json()).toMatchObject({ closed: true, moved: false })
    core.changeSentCount.mockResolvedValue({ ok: false, error: core.COUNT_MOVED })
    expect(await (await change(req("change", body()), ctx)).json()).toMatchObject({ moved: true, closed: false })
  })
})

describe("which week the crew count is for", () => {
  it("the first save carries the week picked on the banner", async () => {
    const res = await save(req("save", { pass: countPass(), countItemId: "ci1", values: [2], week: "current" }), ctx)
    expect(res.status).toBe(200)
    expect(core.openCount.mock.calls[0][0]).toMatchObject({ storeId: store.id, choice: "current" })
  })

  it("switches the open count's week through the pass's own store", async () => {
    const view = { endDay: "2026-12-20", late: false, switchTo: { week: "previous", endDay: "2026-12-13" } }
    core.fileCount.mockResolvedValue({ ok: true, id: "count1", week: view })
    const res = await week(req("week", { pass: countPass(), countId: "count1", week: "current" }), ctx)
    expect(res.status).toBe(200)
    expect((await res.json()).week).toEqual(view)
    expect(core.fileCount).toHaveBeenCalledWith({ accountId: "acc1", storeId: store.id }, "count1", "current")
  })

  it("refuses without a count pass, and says a week already in", async () => {
    expect((await week(req("week", { pass: "nope", countId: "count1", week: "current" }), ctx)).status).toBe(401)
    core.fileCount.mockResolvedValue({ ok: false, error: core.WEEK_DONE })
    const res = await week(req("week", { pass: countPass(), countId: "count1", week: "current" }), ctx)
    expect(res.status).toBe(409)
    expect((await res.json()).weekDone).toBe(true)
  })
})
