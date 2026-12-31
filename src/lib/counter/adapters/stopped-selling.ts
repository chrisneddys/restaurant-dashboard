import { businessDayStartInstant, businessQueryDate } from "@/lib/counter/business-date"
import { bucketKey, expectedUse } from "@/lib/counter/bought-vs-sold"
import { loadSoldRows, loadUseInputs } from "@/lib/counter/adapters/bought-vs-sold"
import { STOPPED_LOOKBACK_DAYS, hasStoppedSelling } from "@/lib/counter/stopped-selling"
import { cached, stableKey } from "@/lib/cache/cached"
import { logger } from "@/lib/logger"

const DAY_MS = 86_400_000
/** Finished days hardly change: an hour. */
const STOPPED_TTL = 3600

type Asked = { key: string; storeId: string; ingredientIds: readonly string[] }

/**
 * The keys of `asked` its store has stopped selling. An item that is several
 * ingredients on file has stopped when every one the store was selling has.
 *
 * What an order uses comes from the same recipes and rules as Inventory's
 * bought vs sold (`expectedUse`), so an item only counts here when a recipe
 * reaches it. Six reads, only when something is asked, over the finished
 * days: today is not over. When it cannot be read nothing has stopped, so the
 * reminder it feeds still shows.
 */
export async function loadStoppedSelling(opts: {
  accountId: string
  asked: ReadonlyArray<Asked>
  today: Date
}): Promise<ReadonlySet<string>> {
  const { accountId, asked } = opts
  if (asked.length === 0) return new Set()
  const today = businessQueryDate(opts.today)
  try {
    const key = `counter:stopped-selling:${accountId}:${today.toISOString().slice(0, 10)}:${stableKey(asked)}`
    return new Set(await cached(key, STOPPED_TTL, ["invoices", `account:${accountId}`], () => readStopped(accountId, asked, today)))
  } catch (err) {
    logger.error("[invoices] could not read what the stores stopped selling", err)
    return new Set()
  }
}

async function readStopped(accountId: string, asked: ReadonlyArray<Asked>, today: Date): Promise<string[]> {
  const marks = Array.from({ length: STOPPED_LOOKBACK_DAYS + 1 }, (_, i) =>
    businessDayStartInstant(new Date(today.getTime() - (STOPPED_LOOKBACK_DAYS - i) * DAY_MS)),
  )
  const [{ book, itemRecipe, addOnRecipe }, sold] = await Promise.all([
    loadUseInputs(accountId),
    loadSoldRows({ accountId, storeIds: [...new Set(asked.map((a) => a.storeId))], marks }),
  ])
  const { use } = expectedUse({ items: sold.items, addOns: sold.addOns, book, itemRecipe, addOnRecipe })
  const all = new Map<string, number>()
  for (const r of sold.items) {
    if (r.canceled || !(r.qty > 0)) continue
    const k = bucketKey(r.storeId, r.seg)
    all.set(k, (all.get(k) ?? 0) + r.qty)
  }
  const days = Array.from({ length: STOPPED_LOOKBACK_DAYS }, (_, i) => i)
  return asked
    .filter(({ storeId, ingredientIds }) => {
      // A recipe amount that won't convert is use we can't see, so a drop may not be one.
      if (ingredientIds.some((id) => book.unconverted.has(id))) return false
      const store = days.map((i) => all.get(bucketKey(storeId, i)) ?? 0)
      const sellers = ingredientIds
        .map((id) => days.map((i) => use.get(bucketKey(storeId, i))?.get(id) ?? 0))
        .filter((item) => item.some((v) => v > 0))
      return sellers.length > 0 && sellers.every((item) => hasStoppedSelling(item, store))
    })
    .map((a) => a.key)
}
