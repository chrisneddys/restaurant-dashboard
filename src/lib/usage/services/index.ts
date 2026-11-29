import { readGithub } from "./github"
import { readNeon } from "./neon"
import { readPusher } from "./pusher"
import { readR2 } from "./r2"
import { readResend } from "./resend"
import { readUpstash } from "./upstash"
import { failed, type ReadResult } from "./types"

export type { Reading, ReadResult } from "./types"

const READERS: [service: string, read: () => Promise<ReadResult>][] = [
  ["neon", readNeon],
  ["upstash", readUpstash],
  ["resend", readResend],
  ["r2", readR2],
  ["pusher", readPusher],
  ["github", readGithub],
]

/** Every service, in parallel. One failing never stops the others. */
export async function readAllServices(
  readers: [string, () => Promise<ReadResult>][] = READERS,
): Promise<ReadResult[]> {
  return Promise.all(
    readers.map(async ([service, read]) => {
      try {
        return await read()
      } catch (error) {
        return failed(service, error instanceof Error ? error.message : String(error))
      }
    }),
  )
}

/** What the roll-up writes to `ServiceUsage`: each reading, or one row that
 * records a read that failed. */
export type ServiceUsageRow = { service: string; metric: string; value: number; ok: boolean; note: string | null }

export function toServiceUsageRows(results: ReadResult[]): ServiceUsageRow[] {
  return results.flatMap((r): ServiceUsageRow[] =>
    r.ok
      ? [
          ...r.readings.map((x) => ({ service: x.service, metric: x.metric, value: x.value, ok: true, note: r.note ?? null })),
          // A good read is recorded too, so the newest `read` row always says
          // how the last attempt went. Without it an old "not connected" row
          // stayed the newest of its kind for as long as it was kept.
          { service: r.service, metric: "read", value: 1, ok: true, note: null },
        ]
      : [{ service: r.service, metric: "read", value: 0, ok: false, note: r.note ?? "failed" }],
  )
}
