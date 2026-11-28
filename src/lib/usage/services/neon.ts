// Neon's consumption API. Reference:
// https://neon.com/docs/guides/consumption-metrics
// Launch plan and above. Calling it does not wake the database.
import { failed, monthStart, notConnected, num, readJson, safely, type ReadResult } from "./types"

const METRICS = ["compute_unit_seconds", "root_branch_bytes_month", "public_network_transfer_bytes"]

type Body = {
  projects?: {
    project_id?: string
    periods?: { consumption?: { timeframe_start?: string; metrics?: { metric_name?: string; value?: unknown }[] }[] }[]
  }[]
}

export const readNeon = safely("neon", async (): Promise<ReadResult> => {
  const key = process.env.NEON_API_KEY
  const org = process.env.NEON_ORG_ID
  const project = process.env.NEON_PROJECT_ID
  if (!key || !org || !project) return notConnected("neon")

  const now = new Date()
  const from = monthStart(now)
  const url = new URL("https://console.neon.tech/api/v2/consumption_history/v2/projects")
  url.searchParams.set("org_id", org)
  url.searchParams.set("project_ids", project)
  url.searchParams.set("from", from.toISOString())
  url.searchParams.set("to", now.toISOString())
  url.searchParams.set("granularity", "daily")
  url.searchParams.set("metrics", METRICS.join(","))
  const body = (await readJson(url.toString(), {
    headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
  })) as Body

  const mine = body.projects?.find((p) => p.project_id === project)
  if (!mine || !Array.isArray(mine.periods)) return failed("neon", "answer had no figures for the project")

  // Compute and transfer add up across the month's days. Storage is reported
  // in byte-months per day, so a day's value divided by the fraction of a
  // month a day is gives the size held that day; the latest day is the size now.
  let compute = 0
  let transfer = 0
  let latestStorage: { at: string; byteMonths: number } | null = null
  for (const period of mine.periods) {
    for (const frame of period.consumption ?? []) {
      for (const m of frame.metrics ?? []) {
        const value = num(m.value)
        if (value === null) continue
        if (m.metric_name === "compute_unit_seconds") compute += value
        else if (m.metric_name === "public_network_transfer_bytes") transfer += value
        else if (m.metric_name === "root_branch_bytes_month") {
          const at = frame.timeframe_start ?? ""
          if (!latestStorage || at > latestStorage.at) latestStorage = { at, byteMonths: value }
        }
      }
    }
  }
  const readings = [
    { service: "neon", metric: "computeSeconds", value: compute },
    { service: "neon", metric: "transferBytes", value: transfer },
  ]
  if (latestStorage) {
    readings.push({ service: "neon", metric: "storageByteMonthsLatestDay", value: latestStorage.byteMonths })
  }
  return { service: "neon", ok: true, readings }
})
