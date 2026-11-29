// Resend's list-emails API. Reference:
// https://resend.com/docs/api-reference/emails/list-emails
// Resend has no usage endpoint on the REST API, so this counts sent emails:
// newest first, 100 a page, stopping at the first one from before this month.
//
// Not on the roll-up's reader list (services/index.ts): this endpoint takes a
// full-access key, and only a sending key is kept. Kept so it can be listed
// again if a full-access key is ever set on the roll-up step.
import { storeDay } from "../store-day"
import { failed, monthStart, notConnected, readJson, safely, type ReadResult } from "./types"

// 3,500, past the plan's 3,000 a month, so the count can reach the limit.
const MAX_PAGES = 35

type Page = { data?: { id?: string; created_at?: string }[]; has_more?: boolean }

export const readResend = safely("resend", async (): Promise<ReadResult> => {
  const key = process.env.RESEND_API_KEY
  if (!key) return notConnected("resend")

  const now = new Date()
  const month = monthStart(now).getTime()
  // The store day, like every other "today" on the Usage page.
  const today = storeDay(now)
  let sentMonth = 0
  let sentToday = 0
  let after: string | undefined
  let complete = false

  for (let page = 0; page < MAX_PAGES && !complete; page++) {
    const url = new URL("https://api.resend.com/emails")
    url.searchParams.set("limit", "100")
    if (after) url.searchParams.set("after", after)
    const body = (await readJson(url.toString(), { headers: { Authorization: `Bearer ${key}` } })) as Page
    if (!Array.isArray(body.data)) return failed("resend", "answer had no list")
    for (const email of body.data) {
      const at = Date.parse(String(email.created_at ?? ""))
      if (!Number.isFinite(at)) continue
      if (at < month) {
        complete = true
        break
      }
      sentMonth++
      if (storeDay(new Date(at)) === today) sentToday++
    }
    after = body.data.at(-1)?.id
    if (!body.has_more || !after) complete = true
  }

  return {
    service: "resend",
    ok: true,
    // Past that the count stops early; the page shows this note.
    note: complete ? undefined : `at least; stopped after ${MAX_PAGES * 100}`,
    readings: [
      { service: "resend", metric: "sent", value: sentMonth },
      { service: "resend", metric: "sentToday", value: sentToday },
    ],
  }
})
