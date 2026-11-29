/** The stores' time zone: a "day" in usage figures is a store day. */
export const USAGE_TIME_ZONE = "America/Los_Angeles"

const DAY = new Intl.DateTimeFormat("en-CA", {
  timeZone: USAGE_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
})

/** The store day (YYYY-MM-DD) an instant falls in. */
export function storeDay(at: Date): string {
  return DAY.format(at)
}
