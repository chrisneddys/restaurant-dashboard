import { getChatOpenAIClient } from "@/lib/chat/openai-client"
import { logger } from "@/lib/logger"
import { recordAiUsage } from "@/lib/monitoring/ai-usage"
import type { Research, WatchItem } from "@/lib/price-watch/email"

/**
 * "Listed elsewhere": for the few increases the email shows in full, one web
 * look-up each for the same product at another restaurant supplier.
 *
 * The rule that matters (owner, 2026-11-03: only real, verifiable numbers):
 * a result is kept only when the page it names is one the search actually
 * opened or cited (`citedUrls`), so every price in the email has a link the
 * reader can open. Nothing here compares the found price with the invoice
 * price or says which is cheaper: packs differ and the model's reading of a
 * pack is not ours. The email shows the listing and says to check the pack.
 *
 * Best effort and never throws: no key, a timeout, a refusal or an answer
 * that does not parse all mean the item simply has no "Listed elsewhere" box.
 * Not reachable from a development session (OpenAI is not on its network),
 * so the parsing is what the tests cover; the first live run is the test of
 * the call itself.
 */

/**
 * gpt-5.4-mini: lists web_search and structured outputs among its features
 * (developers.openai.com/api/docs/models/gpt-5.4-mini, read 2026-12-19). The
 * first live send used gpt-5-mini and OpenAI answered 404 "has been
 * deprecated", so that one email went without a look-up.
 */
export const RESEARCH_MODEL = process.env.PRICE_WATCH_RESEARCH_MODEL ?? "gpt-5.4-mini"
const TIMEOUT_MS = 45_000

const SCHEMA = {
  type: "object",
  properties: {
    found: { type: "boolean" },
    seller: { type: "string" },
    price: { type: "string" },
    url: { type: "string" },
  },
  required: ["found", "seller", "price", "url"],
  additionalProperties: false,
} as const

function promptFor(m: WatchItem): string {
  return [
    `A restaurant in Los Angeles buys this product${m.source?.vendor ? ` from ${m.source.vendor}` : ""}:`,
    `Item: ${m.name}`,
    ...(m.source?.product ? [`As written on the invoice: ${m.source.product}`] : []),
    ``,
    `Search the web for the SAME product (same brand and size where the invoice names them) sold by another restaurant or wholesale supplier that delivers to Los Angeles, with a price shown on the page.`,
    `Answer found=true only when you opened a page that shows that product with its price. Then seller is the supplier's name, price is the price exactly as the page shows it with its pack (for example "$34.41 for a case of 72"), and url is that page's address.`,
    `If you did not find the same product with a price on a page, answer found=false with empty strings. Never estimate a price and never give a search-results address.`,
  ].join("\n")
}

/** Every address the response's search opened or cited. */
export function citedUrls(response: unknown): Set<string> {
  const urls = new Set<string>()
  const output = (response as { output?: unknown })?.output
  if (!Array.isArray(output)) return urls
  for (const item of output as Array<Record<string, unknown>>) {
    const action = item.action as { url?: unknown; sources?: unknown } | undefined
    if (typeof action?.url === "string") urls.add(action.url)
    if (Array.isArray(action?.sources)) for (const s of action.sources as Array<{ url?: unknown }>) if (typeof s?.url === "string") urls.add(s.url)
    if (Array.isArray(item.content)) {
      for (const c of item.content as Array<{ annotations?: unknown }>) {
        if (Array.isArray(c.annotations)) for (const a of c.annotations as Array<{ url?: unknown }>) if (typeof a?.url === "string") urls.add(a.url)
      }
    }
  }
  return urls
}

/** An address without its query, fragment, "www." and trailing slash, for comparing two spellings of one page. */
function pageKey(url: string): string | null {
  try {
    const u = new URL(url)
    if (u.protocol !== "https:" && u.protocol !== "http:") return null
    return `${u.hostname.replace(/^www\./, "")}${u.pathname.replace(/\/+$/, "")}`.toLowerCase()
  } catch {
    return null
  }
}

/**
 * The model's answer narrowed to a `Research`, or null. Untrusted: it must
 * parse, say found, carry a dollar price, and name a page the search cited.
 */
export function parseResearch(text: string, cited: ReadonlySet<string>): Research | null {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  const r = raw as { found?: unknown; seller?: unknown; price?: unknown; url?: unknown }
  if (r?.found !== true || typeof r.seller !== "string" || typeof r.price !== "string" || typeof r.url !== "string") return null
  const seller = r.seller.trim().slice(0, 60)
  const price = r.price.trim().slice(0, 80)
  const key = pageKey(r.url)
  if (!seller || !/\$\s?\d/.test(price) || key === null) return null
  const citedKeys = new Set([...cited].map(pageKey))
  if (!citedKeys.has(key)) return null
  return { seller, price, url: r.url.trim() }
}

async function researchOne(m: WatchItem): Promise<Research | null> {
  const started = Date.now()
  try {
    const client = getChatOpenAIClient()
    const response = await client.responses.create(
      {
        model: RESEARCH_MODEL,
        tools: [{ type: "web_search", user_location: { type: "approximate", country: "US", region: "California", city: "Los Angeles" } }],
        include: ["web_search_call.action.sources"],
        input: promptFor(m),
        text: { format: { type: "json_schema", name: "listing", strict: true, schema: SCHEMA } },
      } as never,
      { timeout: TIMEOUT_MS },
    )
    const usage = (response as { usage?: { input_tokens?: number; output_tokens?: number; input_tokens_details?: { cached_tokens?: number } } }).usage
    await recordAiUsage({
      feature: "price-watch-research",
      provider: "openai",
      model: RESEARCH_MODEL,
      inputTokens: usage?.input_tokens ?? 0,
      outputTokens: usage?.output_tokens ?? 0,
      cachedTokens: usage?.input_tokens_details?.cached_tokens ?? 0,
      durationMs: Date.now() - started,
    })
    return parseResearch((response as { output_text?: string }).output_text ?? "", citedUrls(response))
  } catch (err) {
    logger.warn("[prices.weekly-email] look-up failed", { item: m.name, error: err instanceof Error ? err.message : String(err) })
    return null
  }
}

/** One look-up per item, together. A map by item id; an item with nothing found is absent. */
export async function researchListings(items: ReadonlyArray<WatchItem>): Promise<Map<string, Research>> {
  const out = new Map<string, Research>()
  if (!process.env.OPENAI_API_KEY || items.length === 0) return out
  const found = await Promise.all(items.map(researchOne))
  found.forEach((r, i) => {
    if (r) out.set(items[i].id, r)
  })
  return out
}
