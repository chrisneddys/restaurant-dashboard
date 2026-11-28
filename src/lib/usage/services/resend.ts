// Resend's list-emails API. Reference:
// https://resend.com/docs/api-reference/emails/list-emails
// Resend has no usage endpoint on the REST API, so this counts sent emails:
// newest first, 100 a page, stopping at the first one from before this month.
import { dayStart, failed, monthStart, notConnected, readJson, safely, type ReadResult } from "./types"

const MAX_PAGES = 10

type Page = { data?: { id?: string; created_at?: string }[]; has_more?: boolean }

export const readResend = safely("resend", async (): Promise<ReadResult> => {
  const key = process.env.RESEND_API_KEY
  if (!key) return notConnected("resend")

  const now = new Date()
  const month = monthStart(now).getTime()
  const day = dayStart(now).getTime()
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
      if (at >= day) sentToday++
    }
    after = body.data.at(-1)?.id
    if (!body.has_more || !after) complete = true
  }

  return {
    service: "resend",
    ok: true,
    // Past 1,000 emails in a month the count stops early; say so.
    note: complete ? undefined : `at least; stopped after ${MAX_PAGES * 100}`,
    readings: [
      { service: "resend", metric: "sent", value: sentMonth },
      { service: "resend", metric: "sentToday", value: sentToday },
    ],
  }
})
