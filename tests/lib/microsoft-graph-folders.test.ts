// Which mail the invoice sync reads: deleted mail is left out, junk is marked,
// and a folder that cannot be looked up never stops the bills.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { fetchInvoiceEmails } from "@/lib/microsoft-graph"

vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

const mail = (id: string, parentFolderId: string) => ({ id, subject: id, receivedDateTime: "2026-12-28T00:00:00Z", from: null, hasAttachments: true, parentFolderId })

function stub(foldersWork: boolean) {
  vi.stubGlobal("fetch", vi.fn(async (url: string | URL) => {
    const u = String(url)
    if (u.includes("oauth2")) return Response.json({ access_token: "t", expires_in: 3600 })
    const folder = /mailFolders\/(\w+)/.exec(u)?.[1]
    if (folder) return foldersWork ? Response.json({ id: `id-${folder}` }) : new Response("{}", { status: 403 })
    return Response.json({ value: [mail("a", "inbox"), mail("b", "id-junkemail"), mail("c", "id-deleteditems")] })
  }))
}

beforeEach(() => {
  for (const k of ["TENANT_ID", "CLIENT_ID", "CLIENT_SECRET", "MAIL_USER_ID"]) vi.stubEnv(`MICROSOFT_${k}`, "x")
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe("fetchInvoiceEmails", () => {
  it("drops deleted mail and marks junk", async () => {
    stub(true)
    expect((await fetchInvoiceEmails(new Date())).map((m) => [m.id, m.isJunk === true])).toEqual([["a", false], ["b", true]])
  })

  it("reads everything when the folders can't be looked up", async () => {
    stub(false)
    expect((await fetchInvoiceEmails(new Date())).map((m) => m.id)).toEqual(["a", "b", "c"])
  })
})
