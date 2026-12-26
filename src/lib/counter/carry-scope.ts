import { scopeQuery } from "@/lib/counter/url-state"

/**
 * An in-app link with the store and dates on screen carried along, so "Open
 * P&L" opens the week just read and not the default day. A link that names its
 * own store or its own day keeps it.
 */
export function carryScope(href: string, params: URLSearchParams): string {
  const [rest, hash] = href.split("#")
  const [path, own = ""] = rest.split("?")
  const out = new URLSearchParams(own)
  const ownDays = ["range", "from", "to", "date", "day"].some((k) => out.has(k))
  for (const [k, v] of new URLSearchParams(scopeQuery(params))) {
    if (!out.has(k) && (k === "store" || !ownDays)) out.set(k, v)
  }
  const q = out.toString()
  return `${path}${q ? `?${q}` : ""}${hash ? `#${hash}` : ""}`
}
