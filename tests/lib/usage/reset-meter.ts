/**
 * Empties the usage meter between tests. The meter keeps its state on a
 * `globalThis` symbol (see src/lib/usage/meter.ts), so a test can reset it
 * without a production export.
 */
export function resetMeterForTest(): void {
  const state = (globalThis as unknown as Record<symbol, Record<string, unknown> | undefined>)[Symbol.for("chrisneddys.usage.meter")]
  if (!state) return
  state.counts = new Map()
  state.oldest = 0
  state.lastCpu = process.cpuUsage()
  ;(state.traces as Map<unknown, unknown>).clear()
  ;(state.ended as Map<unknown, unknown>).clear()
  state.defaultSource = "other"
}
