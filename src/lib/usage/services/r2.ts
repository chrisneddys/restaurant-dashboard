// Cloudflare's GraphQL analytics for R2. Reference:
// https://developers.cloudflare.com/r2/platform/metrics-analytics/
// Query shape checked against the live account on 2026-11-27. Needs a token
// that can read account analytics; the R2 object keys the app uses cannot.
import { failed, monthStart, notConnected, num, readJson, safely, type ReadResult } from "./types"

const QUERY = `query($account: String!, $bucket: String!, $from: Time!, $to: Time!, $day: Date!) {
  viewer { accounts(filter: { accountTag: $account }) {
    storage: r2StorageAdaptiveGroups(limit: 10, filter: { date_geq: $day, bucketName: $bucket }, orderBy: [date_DESC]) {
      max { payloadSize objectCount }
    }
    ops: r2OperationsAdaptiveGroups(limit: 100, filter: { datetime_geq: $from, datetime_lt: $to, bucketName: $bucket }) {
      sum { requests } dimensions { actionType }
    }
  } }
}`

/** Cloudflare bills these as Class B (reads). Everything else that changes or
 * lists is Class A (writes); deletes are free and counted as neither. */
const READS = new Set(["GetObject", "HeadObject", "HeadBucket", "UsageSummary"])
const FREE = new Set(["DeleteObject", "DeleteBucket", "AbortMultipartUpload"])

type Body = {
  errors?: { message?: string }[] | null
  data?: {
    viewer?: {
      accounts?: {
        storage?: { max?: { payloadSize?: unknown; objectCount?: unknown } }[]
        ops?: { sum?: { requests?: unknown }; dimensions?: { actionType?: string } }[]
      }[]
    }
  }
}

/** `https://<account>.r2.cloudflarestorage.com`: GitHub has the endpoint as a
 * secret, not the account id on its own. */
function accountFromEndpoint(endpoint: string | undefined): string | undefined {
  const match = /^https?:\/\/([0-9a-f]{32})\.r2\.cloudflarestorage\.com/i.exec(endpoint ?? "")
  return match?.[1]
}

export const readR2 = safely("r2", async (): Promise<ReadResult> => {
  const token = process.env.CLOUDFLARE_ANALYTICS_TOKEN
  const account = process.env.R2_ACCOUNT_ID || accountFromEndpoint(process.env.R2_ENDPOINT)
  const bucket = process.env.R2_BUCKET_NAME
  if (!token || !account || !bucket) return notConnected("r2")

  const now = new Date()
  // Yesterday as well as today: early in a UTC day there is no row for today yet.
  const day = new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10)
  const body = (await readJson("https://api.cloudflare.com/client/v4/graphql", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      query: QUERY,
      variables: { account, bucket, from: monthStart(now).toISOString(), to: now.toISOString(), day },
    }),
  })) as Body

  if (body.errors?.length) return failed("r2", body.errors[0]?.message ?? "query refused")
  const data = body.data?.viewer?.accounts?.[0]
  if (!data || !Array.isArray(data.ops) || !Array.isArray(data.storage)) {
    return failed("r2", "answer had no figures for the account")
  }

  let writes = 0
  let reads = 0
  for (const op of data.ops) {
    const n = num(op.sum?.requests)
    const action = op.dimensions?.actionType
    if (n === null || !action || FREE.has(action)) continue
    if (READS.has(action)) reads += n
    else writes += n
  }
  const readings = [
    { service: "r2", metric: "writes", value: writes },
    { service: "r2", metric: "reads", value: reads },
  ]
  const stored = num(data.storage[0]?.max?.payloadSize)
  const objects = num(data.storage[0]?.max?.objectCount)
  if (stored !== null) readings.push({ service: "r2", metric: "storedBytes", value: stored })
  if (objects !== null) readings.push({ service: "r2", metric: "objects", value: objects })
  return { service: "r2", ok: true, readings }
})
