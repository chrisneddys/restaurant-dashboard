import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const openTvChannels = vi.hoisted(() => vi.fn())
vi.mock("@/lib/screens/push", () => ({ openTvChannels }))

import { readAllServices, toServiceUsageRows } from "@/lib/usage/services"
import { readGithub } from "@/lib/usage/services/github"
import { readNeon } from "@/lib/usage/services/neon"
import { readPusher } from "@/lib/usage/services/pusher"
import { readR2 } from "@/lib/usage/services/r2"
import { readResend } from "@/lib/usage/services/resend"
import { readUpstash } from "@/lib/usage/services/upstash"

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
const fetchMock = vi.fn()
const byMetric = (r: { readings: { metric: string; value: number }[] }) =>
  Object.fromEntries(r.readings.map((x) => [x.metric, x.value]))

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal("fetch", fetchMock)
  vi.useFakeTimers({ now: new Date("2026-11-28T08:00:00Z"), toFake: ["Date"] })
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const ENV: Record<string, Record<string, string>> = {
  neon: { NEON_API_KEY: "k", NEON_ORG_ID: "org-1", NEON_PROJECT_ID: "proj-1" },
  upstash: { UPSTASH_EMAIL: "e@x", UPSTASH_API_KEY: "k", UPSTASH_REDIS_ID: "db-1" },
  resend: { RESEND_API_KEY: "k" },
  r2: { CLOUDFLARE_ANALYTICS_TOKEN: "t", R2_ACCOUNT_ID: "acc", R2_BUCKET_NAME: "bucket", R2_ENDPOINT: "" },
  github: { GITHUB_TOKEN: "t", GITHUB_REPOSITORY: "owner/repo" },
}
const connect = (service: string) => {
  for (const [k, v] of Object.entries(ENV[service])) vi.stubEnv(k, v)
}
const READERS = { neon: readNeon, upstash: readUpstash, resend: readResend, r2: readR2, github: readGithub }

describe.each(Object.keys(READERS) as (keyof typeof READERS)[])("%s reader", (service) => {
  it("says not connected and asks nothing when a key is missing", async () => {
    for (const k of Object.keys(ENV[service])) vi.stubEnv(k, "")
    await expect(READERS[service]()).resolves.toEqual({ service, ok: false, note: "not connected", readings: [] })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each([401, 500])("records a %s and does not reject", async (status) => {
    connect(service)
    fetchMock.mockResolvedValue(json({ message: "no" }, status))
    const r = await READERS[service]()
    expect(r.ok).toBe(false)
    expect(r.note).toContain(String(status))
    expect(r.readings).toEqual([])
  })

  it("records an answer of the wrong shape", async () => {
    connect(service)
    fetchMock.mockResolvedValue(json({ unexpected: true }))
    const r = await READERS[service]()
    expect(r.ok).toBe(false)
    expect(r.note).toBeTruthy()
  })

  it("records a network failure", async () => {
    connect(service)
    fetchMock.mockRejectedValue(new TypeError("fetch failed"))
    const r = await READERS[service]()
    expect(r).toMatchObject({ service, ok: false, note: "fetch failed" })
  })
})

describe("good answers", () => {
  it("neon: adds compute and transfer across days and keeps the latest storage", async () => {
    connect("neon")
    const day = (start: string, cu: number, bytes: number, out: number) => ({
      timeframe_start: start,
      metrics: [
        { metric_name: "compute_unit_seconds", value: cu },
        { metric_name: "root_branch_bytes_month", value: bytes },
        { metric_name: "public_network_transfer_bytes", value: out },
      ],
    })
    fetchMock.mockResolvedValue(
      json({
        projects: [
          { project_id: "other", periods: [{ consumption: [day("2026-11-27T00:00:00Z", 9999, 1, 1)] }] },
          {
            project_id: "proj-1",
            periods: [
              { consumption: [day("2026-11-26T00:00:00Z", 100, 500, 10)] },
              { consumption: [day("2026-11-27T00:00:00Z", 250, 700, 30)] },
            ],
          },
        ],
      }),
    )
    const r = await readNeon()
    expect(r.ok).toBe(true)
    expect(byMetric(r)).toEqual({ computeSeconds: 350, transferBytes: 40, storageBytes: 700 })
    const url = new URL(fetchMock.mock.calls[0][0])
    expect(url.searchParams.get("org_id")).toBe("org-1")
    expect(url.searchParams.get("from")).toBe("2026-11-01T00:00:00.000Z")
    expect(url.searchParams.get("granularity")).toBe("daily")
  })

  it("upstash: reads the month's commands, today's and the size", async () => {
    connect("upstash")
    fetchMock.mockResolvedValue(
      json({ total_monthly_requests: 47986, daily_net_commands: 4279, current_storage: 449783, total_monthly_bandwidth: 136043438 }),
    )
    const r = await readUpstash()
    expect(byMetric(r)).toEqual({ commands: 47986, commandsToday: 4279, storageBytes: 449783, bandwidthBytes: 136043438 })
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe(`Basic ${Buffer.from("e@x:k").toString("base64")}`)
  })

  it("resend: counts this month's and today's, and stops at last month", async () => {
    connect("resend")
    fetchMock.mockResolvedValueOnce(
      json({
        has_more: true,
        data: [
          { id: "z", created_at: "2026-11-28T08:00:00Z" },
          { id: "a", created_at: "2026-11-28 07:00:00.000000+00" },
          { id: "b", created_at: "2026-11-28T01:00:00Z" },
          { id: "c", created_at: "2026-11-10T01:00:00Z" },
          { id: "d", created_at: "2026-10-31T23:00:00Z" },
        ],
      }),
    )
    const r = await readResend()
    expect(r.ok).toBe(true)
    expect(r.note).toBeUndefined()
    // "Today" is the store day: at 08:00 UTC it is midnight in Los Angeles,
    // so the two sent earlier in the UTC day were sent yesterday.
    expect(byMetric(r)).toEqual({ sent: 4, sentToday: 1 })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it("resend: follows pages, and says 'at least' when it gives up", async () => {
    connect("resend")
    let n = 0
    fetchMock.mockImplementation(async () =>
      json({ has_more: true, data: Array.from({ length: 100 }, () => ({ id: `e${n++}`, created_at: "2026-11-20T00:00:00Z" })) }),
    )
    const r = await readResend()
    expect(fetchMock).toHaveBeenCalledTimes(35)
    expect(new URL(fetchMock.mock.calls[1][0]).searchParams.get("after")).toBe("e99")
    expect(byMetric(r).sent).toBe(3500)
    expect(r.note).toContain("at least")
  })

  it("r2: splits operations into writes and reads and leaves deletes out", async () => {
    connect("r2")
    const op = (actionType: string, requests: number) => ({ sum: { requests }, dimensions: { actionType } })
    fetchMock.mockResolvedValue(
      json({
        errors: null,
        data: {
          viewer: {
            accounts: [
              {
                storage: [{ max: { payloadSize: 891289749, objectCount: 2497 } }, { max: { payloadSize: 1, objectCount: 1 } }],
                ops: [op("PutObject", 689), op("ListObjects", 91), op("UploadPart", 30), op("GetObject", 598), op("HeadObject", 5), op("DeleteObject", 1)],
              },
            ],
          },
        },
      }),
    )
    const r = await readR2()
    expect(byMetric(r)).toEqual({ writes: 810, reads: 603, storedBytes: 891289749, objects: 2497 })
    const sent = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(sent.variables).toMatchObject({ account: "acc", bucket: "bucket", from: "2026-11-01T00:00:00.000Z", day: "2026-11-27" })
  })

  it("r2: takes the account from the endpoint when the id is not set", async () => {
    connect("r2")
    vi.stubEnv("R2_ACCOUNT_ID", "")
    vi.stubEnv("R2_ENDPOINT", `https://${"ab12".repeat(8)}.r2.cloudflarestorage.com`)
    fetchMock.mockResolvedValue(json({ data: { viewer: { accounts: [{ storage: [], ops: [] }] } } }))
    await expect(readR2()).resolves.toMatchObject({ ok: true })
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).variables.account).toBe("ab12".repeat(8))
  })

  it("r2: records a query Cloudflare refused", async () => {
    connect("r2")
    fetchMock.mockResolvedValue(json({ errors: [{ message: "not authorized" }], data: null }))
    await expect(readR2()).resolves.toMatchObject({ ok: false, note: "not authorized" })
  })

  it("github: reads run counts for today and the month", async () => {
    connect("github")
    fetchMock.mockImplementation(async (url: string) =>
      json({ total_count: new URL(url).searchParams.get("created") === ">=2026-11-28" ? 41 : 1380 }),
    )
    expect(byMetric(await readGithub())).toEqual({ runsToday: 41, runs: 1380 })
  })

  it("pusher: open channels, off, and no answer", async () => {
    openTvChannels.mockResolvedValueOnce(7)
    expect(byMetric(await readPusher())).toEqual({ connections: 7 })
    openTvChannels.mockResolvedValueOnce("off")
    await expect(readPusher()).resolves.toMatchObject({ ok: false, note: "not connected" })
    openTvChannels.mockResolvedValueOnce(null)
    await expect(readPusher()).resolves.toMatchObject({ ok: false, note: "did not answer" })
    openTvChannels.mockRejectedValueOnce(new Error("boom"))
    await expect(readPusher()).resolves.toMatchObject({ ok: false, note: "boom" })
  })
})

describe("readAllServices", () => {
  it("returns the others when one reader throws", async () => {
    const good = (service: string) => async () => ({ service, ok: true, readings: [{ service, metric: "m", value: 1 }] })
    const results = await readAllServices([
      ["a", good("a")],
      ["b", async () => { throw new Error("broken") }],
      ["c", good("c")],
    ])
    expect(results.map((r) => [r.service, r.ok])).toEqual([["a", true], ["b", false], ["c", true]])
    expect(toServiceUsageRows(results)).toEqual([
      { service: "a", metric: "m", value: 1, ok: true, note: null },
      { service: "a", metric: "read", value: 1, ok: true, note: null },
      { service: "b", metric: "read", value: 0, ok: false, note: "broken" },
      { service: "c", metric: "m", value: 1, ok: true, note: null },
      { service: "c", metric: "read", value: 1, ok: true, note: null },
    ])
  })
})
