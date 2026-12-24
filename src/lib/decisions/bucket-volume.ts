export type VolumeBucket = "busy" | "normal" | "slow"

/**
 * Bucket a day's predicted revenue against the mean of the last seven closed
 * days' SOLD figures. (Until 2026-12-23 the baseline was days 8 to 14 of the
 * same forward forecast, so "on last week" compared with the week after.)
 */
export function bucketByMean(
  predicted: number,
  trailing7Mean: number,
): VolumeBucket {
  if (trailing7Mean <= 0) return "normal"
  if (predicted >= trailing7Mean * 1.15) return "busy"
  if (predicted <= trailing7Mean * 0.85) return "slow"
  return "normal"
}

/**
 * What the last seven closed days sold, oldest first, or null when any store
 * the forecast covers is missing a day: a week with a hole is not a week.
 *
 * Only the forecast's own stores count. A store with no trained model has
 * sales and no forecast, and adding its sales here would read as a collapse.
 */
export function lastSevenSold(input: {
  rows: ReadonlyArray<{ storeId: string; date: string; net: number }>
  forecastStoreIds: readonly string[]
  /** The seven day keys before today, oldest first. */
  dayKeys: readonly string[]
}): number[] | null {
  const { rows, forecastStoreIds, dayKeys } = input
  if (forecastStoreIds.length === 0) return null
  const net = new Map(rows.map((r) => [`${r.storeId}|${r.date}`, r.net]))
  const out: number[] = []
  for (const day of dayKeys) {
    let total = 0
    for (const id of forecastStoreIds) {
      const v = net.get(`${id}|${day}`)
      if (v === undefined) return null
      total += v
    }
    out.push(total)
  }
  return out
}

/** Change against the same weekday last week; null with nothing to compare. */
export function pctVsLastWeek(predicted: number, sold: number | null | undefined): number | null {
  if (sold == null || sold <= 0) return null
  return (predicted - sold) / sold
}
