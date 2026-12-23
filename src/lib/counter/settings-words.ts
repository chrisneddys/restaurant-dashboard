/** The words Settings and the phone's More share. Safe in the browser. */

/**
 * The notification switches, for desk and phone. Only what an email really
 * reads is listed: `notifyInvoices` is (`invoice-check-send.ts`), and
 * `notifyWeeklyReport` and `notifyAnomaly` are stored but nothing reads them.
 * Give one a row here the day something does.
 */
export const NOTIFICATION_SWITCHES = [
  { key: "invoices", label: "Invoice check email", detail: "When an invoice needs a look" },
] as const

const ZONES: Record<string, string> = {
  "America/Los_Angeles": "Los Angeles time",
  "America/Phoenix": "Phoenix time",
  "America/Denver": "Denver time",
  "America/Chicago": "Chicago time",
  "America/New_York": "New York time",
}

/** "America/Los_Angeles" → "Los Angeles time". */
export function zoneWords(zone: string): string {
  return ZONES[zone] ?? `${zone.split("/").at(-1)!.replaceAll("_", " ")} time`
}
