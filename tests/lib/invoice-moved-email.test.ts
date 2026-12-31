import { describe, expect, it } from "vitest"
import { storedPdfPositions } from "@/lib/invoice-moved-email"

const AT = "2026-12-30T15:00:00Z"
const email = (id: string, over: object = {}) => ({ id, subject: "Invoice 9", receivedDateTime: AT, ...over })
const row = (emailMessageId: string, emailAttachmentIndex = 0, over: object = {}) => ({
  emailMessageId, emailAttachmentIndex, emailSubject: "Invoice 9", emailReceivedAt: new Date(AT), ...over,
})
const plain = (m: Map<string, Set<number>>) => Object.fromEntries([...m].map(([k, v]) => [k, [...v].sort()]))

describe("storedPdfPositions", () => {
  it("knows an email by its id", () => {
    expect(plain(storedPdfPositions([email("a"), email("b", { subject: "Other" })], [row("a", 0), row("a", 1)]))).toEqual({ a: [0, 1] })
  })
  it("follows an email that was moved to another folder", () => {
    expect(plain(storedPdfPositions([email("new")], [row("old", 0), row("old", 1)]))).toEqual({ new: [0, 1] })
  })
  it("adds the moved rows to what the new id already stored", () => {
    expect(plain(storedPdfPositions([email("new")], [row("old", 0), row("new", 1)]))).toEqual({ new: [0, 1] })
  })
  it("reads a second bill sent the same second: the first is still in the mailbox", () => {
    expect(plain(storedPdfPositions([email("a"), email("b")], [row("a")]))).toEqual({ a: [0] })
  })
  it("does not guess between two emails, or two lost ids", () => {
    expect(plain(storedPdfPositions([email("x"), email("y")], [row("old")]))).toEqual({})
    expect(plain(storedPdfPositions([email("x")], [row("old1"), row("old2")]))).toEqual({})
  })
  it("reads a bill again when it is rescued from junk", () => {
    const junk = row("old", 0, { reviewReasons: [{ kind: "junk_mail", message: "" }] })
    expect(plain(storedPdfPositions([email("new")], [junk]))).toEqual({})
    expect(plain(storedPdfPositions([email("new", { isJunk: true })], [junk]))).toEqual({ new: [0] })
  })
  it("needs the same time and subject", () => {
    expect(plain(storedPdfPositions([email("new")], [row("old", 0, { emailSubject: "Invoice 10" })]))).toEqual({})
    expect(plain(storedPdfPositions([email("new")], [row("old", 0, { emailReceivedAt: new Date("2026-12-30T15:00:01Z") })]))).toEqual({})
  })
})
