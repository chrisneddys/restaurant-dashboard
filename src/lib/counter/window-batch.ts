import { cache } from "react"
import { WINDOW_MS } from "@/lib/counter/day-batch"

/**
 * One query for several date windows asked for in the same page render, when
 * the rows cannot be cut by day.
 *
 * Menu and Product mix read the same item figures for the range and for its
 * comparison window (yesterday and the same day last week), and each window
 * was its own set of queries: the grouped COGS read, the item gross, the
 * discounted order lines, the order count. Their rows are summed over the
 * window (one row per item, not per day), so `./day-batch`'s "read the wider
 * span and cut" does not apply. What does: the per-window statements, as
 * they were, joined with `UNION ALL` and tagged with the window's position,
 * so each window's part is planned and summed exactly as its own query was,
 * and the round trips are one.
 *
 * Callers that arrive within `WINDOW_MS` of each other with the same `group`
 * (the read, the account, the stores, any other filter: everything but the
 * window) share one `loadMany` over the distinct windows asked for; each gets
 * back its own window's rows, as its own copy. Inside a render the queue is
 * per request (React `cache`); outside one the read runs at once for the one
 * window, as `./day-batch` does.
 */

interface Waiter<Row> {
  at: number
  resolve: (rows: Row[]) => void
  reject: (err: unknown) => void
}

interface Queue<W, Row> {
  windows: W[]
  keys: string[]
  waiters: Waiter<Row>[]
  loadMany: (windows: W[]) => Promise<Row[][]>
}

const queuesThisRequest = cache(() => new Map<string, Queue<unknown, unknown>>())

function inRequest(): boolean {
  return queuesThisRequest() === queuesThisRequest()
}

/**
 * Rows for `window`, read in one query with every other window of `group`
 * asked for in this render. `loadMany` gets the distinct windows and returns
 * one row list per window, in the same order; `key` says when two windows are
 * the same.
 */
export function batchedWindows<W, Row>(input: {
  group: string
  window: W
  key: (window: W) => string
  loadMany: (windows: W[]) => Promise<Row[][]>
}): Promise<Row[]> {
  const { group, window, key, loadMany } = input
  if (!inRequest()) return loadMany([window]).then((all) => all[0] ?? [])

  const queues = queuesThisRequest()
  let queue = queues.get(group) as Queue<W, Row> | undefined
  if (!queue) {
    const fresh: Queue<W, Row> = { windows: [], keys: [], waiters: [], loadMany }
    queue = fresh
    queues.set(group, fresh as Queue<unknown, unknown>)
    setTimeout(() => {
      queues.delete(group)
      flush(fresh)
    }, WINDOW_MS)
  }
  const q = queue
  const k = key(window)
  let at = q.keys.indexOf(k)
  if (at === -1) {
    at = q.keys.length
    q.keys.push(k)
    q.windows.push(window)
  }
  return new Promise<Row[]>((resolve, reject) => {
    q.waiters.push({ at, resolve, reject })
  })
}

function flush<W, Row>(queue: Queue<W, Row>): void {
  const { windows, waiters, loadMany } = queue
  // Through a promise, so a loader that throws synchronously still rejects
  // its callers instead of leaving them waiting.
  Promise.resolve()
    .then(() => loadMany(windows))
    .then(
      // Each caller its own copy: one that edits its rows cannot change what
      // another section reads.
      (all) => {
        for (const w of waiters) w.resolve(structuredClone(all[w.at] ?? []))
      },
      (err) => {
        for (const w of waiters) w.reject(err)
      },
    )
}
