/*
 * What an owner reads when part of an answer could not be read, and when
 * they read nothing because the turn recovered. On 2026-12-22 a finished
 * answer carried `unknown column "id" for this dataset; columns: store, ...`.
 */
import { describe, expect, it } from "vitest"

import { failureClause, openFailures, readFailedReasons } from "@/lib/counter/ask-meta"

const LIVE_ERROR = 'Error: unknown column "id" for this dataset; columns: store, day, week, month, weekday, vendor'

describe("failureClause", () => {
  it.each([
    [undefined, "could not be read just now"],
    ["   ", "could not be read just now"],
    ["Error: ETIMEDOUT", "took too long to read"],
    ["the request timed out after 30s", "took too long to read"],
    ["AbortError: signal aborted", "took too long to read"],
    ["store(s) not owned by this user: abc", "not available on this account"],
    ["403 Forbidden", "not available on this account"],
    ["429 Too Many Requests", "too many questions at once"],
    ["rate-limit exceeded", "too many questions at once"],
  ])("%s", (raw, words) => {
    expect(failureClause(raw)).toBe(words)
  })

  it("never prints the message itself", () => {
    for (const raw of [LIVE_ERROR, "ECONNRESET reading from upstream", 'relation "Invoice" does not exist', "z".repeat(300)]) {
      expect(failureClause(raw)).toBe("could not be read just now")
    }
  })
})

describe("openFailures", () => {
  it("a lookup that came back later settles its own miss", () => {
    expect(openFailures({ queryData: LIVE_ERROR }, { after: ["queryData"] })).toEqual({})
    expect(openFailures({ getRatings: "timed out" }, { after: ["getRatings"] })).toEqual({})
  })

  it("a wrongly asked lookup is settled by any lookup that answered", () => {
    expect(openFailures({ queryData: LIVE_ERROR }, { ever: ["listInvoices", "fileReturn"] })).toEqual({})
  })

  it("keeps a source that really did not come back", () => {
    const e = { getRatings: "timed out" }
    expect(openFailures(e, { ever: ["getDailySales", "getRatings"] })).toEqual(e)
    expect(openFailures(e, { after: ["getDailySales"] })).toEqual(e)
  })

  it("filing the answer or reading the catalogue settles nothing", () => {
    const e = { queryData: LIVE_ERROR }
    expect(openFailures(e, { ever: ["fileReturn", "describeSchema", "listStores"] })).toEqual(e)
  })
})

describe("readFailedReasons", () => {
  it("reads the ChatTurn.toolErrors shape", () => {
    expect(readFailedReasons({ getRatings: "timed out" })).toEqual({ getRatings: "timed out" })
  })

  it("drops empty and non-string messages rather than carrying them", () => {
    expect(readFailedReasons({ a: "", b: "   ", c: 4, d: null, e: "x" })).toEqual({ e: "x" })
  })

  it("returns an empty map for anything that is not an object", () => {
    for (const v of [null, undefined, "nope", 3, ["a"]]) expect(readFailedReasons(v)).toEqual({})
  })
})
