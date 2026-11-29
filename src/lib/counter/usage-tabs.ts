/**
 * The Usage page's tabs. In a plain module, not the client view, because the
 * server page reads `?tab=` with `usageTabOf` and a server component cannot
 * call a function exported from a "use client" file.
 */
export const USAGE_TABS = [
  { key: "summary", label: "Summary" },
  { key: "sources", label: "Sources" },
  { key: "services", label: "Services" },
  { key: "live", label: "Live" },
  { key: "days", label: "Days" },
] as const
export type UsageTab = (typeof USAGE_TABS)[number]["key"]

export function usageTabOf(value: string | string[] | undefined): UsageTab {
  const v = Array.isArray(value) ? value[0] : value
  return USAGE_TABS.some((t) => t.key === v) ? (v as UsageTab) : "summary"
}
