// Upstash's developer API. Reference:
// https://upstash.com/docs/devops/developer-api/redis/get_database_stats
// The monthly totals trail by a couple of minutes.
import { failed, notConnected, num, readJson, safely, type ReadResult } from "./types"

export const readUpstash = safely("upstash", async (): Promise<ReadResult> => {
  const email = process.env.UPSTASH_EMAIL
  const key = process.env.UPSTASH_API_KEY
  const id = process.env.UPSTASH_REDIS_ID
  if (!email || !key || !id) return notConnected("upstash")

  const body = (await readJson(`https://api.upstash.com/v2/redis/stats/${encodeURIComponent(id)}`, {
    headers: { Authorization: `Basic ${Buffer.from(`${email}:${key}`).toString("base64")}` },
  })) as Record<string, unknown>

  const month = num(body.total_monthly_requests)
  if (month === null) return failed("upstash", "answer had no monthly total")
  const readings = [{ service: "upstash", metric: "commands", value: month }]
  const today = num(body.daily_net_commands)
  if (today !== null) readings.push({ service: "upstash", metric: "commandsToday", value: today })
  const storage = num(body.current_storage)
  if (storage !== null) readings.push({ service: "upstash", metric: "storageBytes", value: storage })
  const bandwidth = num(body.total_monthly_bandwidth)
  if (bandwidth !== null) readings.push({ service: "upstash", metric: "bandwidthBytes", value: bandwidth })
  return { service: "upstash", ok: true, readings }
})
