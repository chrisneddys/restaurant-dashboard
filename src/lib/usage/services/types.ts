/**
 * A service's own figure for its usage. Each reader makes a request or two to
 * the service's API, never rejects, and says "not connected" when its key is
 * not set, so one missing secret never stops the others.
 */
export type Reading = { service: string; metric: string; value: number }
export type ReadResult = { service: string; ok: boolean; note?: string; readings: Reading[] }

export const notConnected = (service: string): ReadResult => ({
  service,
  ok: false,
  note: "not connected",
  readings: [],
})

export const failed = (service: string, note: string): ReadResult => ({
  service,
  ok: false,
  note: note.slice(0, 200),
  readings: [],
})

const TIMEOUT_MS = 8000

/** GET or POST JSON with a timeout. Throws with the status on a refusal. */
export async function readJson(url: string, init: RequestInit = {}): Promise<unknown> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" })
  if (!res.ok) throw new Error(`answered ${res.status}`)
  return res.json()
}

/** Wraps a reader so that nothing it does can reject. */
export function safely(service: string, read: () => Promise<ReadResult>): () => Promise<ReadResult> {
  return async () => {
    try {
      return await read()
    } catch (error) {
      return failed(service, error instanceof Error ? error.message : String(error))
    }
  }
}

export const num = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null

export const monthStart = (now: Date): Date =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
export const dayStart = (now: Date): Date =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
