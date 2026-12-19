import OpenAI from "openai"

let cachedClient: OpenAI | null = null

export function getChatOpenAIClient(): OpenAI {
  if (cachedClient) return cachedClient
  const apiKey = process.env.OPENAI_API_KEY
  if (!apiKey) throw new Error("OPENAI_API_KEY is not set")
  cachedClient = new OpenAI({ apiKey, timeout: 60_000 })
  return cachedClient
}

/**
 * gpt-5.4-mini, not gpt-5-mini. OpenAI shut gpt-5-mini down in December 2026:
 * on 2026-12-19 every Ask turn (Quick and Careful alike, both run on this
 * model) came back 404 "The model `gpt-5-mini` has been deprecated". 5.4-mini
 * is the replacement OpenAI names for it and is still a reasoning model, so
 * `CHAT_REASONING_EFFORT` and the Quick/Careful efforts keep their meaning.
 * It costs about three times as much per token (see `PRICING_PER_MTOK`).
 */
export const CHAT_ROUTING_MODEL =
  process.env.CHAT_ROUTING_MODEL ?? "gpt-5.4-mini"

/**
 * How hard the routing model thinks before it acts. See the long note at the
 * `streamText` call in `src/app/api/chat/route.ts` for the measurements that
 * chose `low` — briefly: the unset default is `medium`, and medium cost the
 * owner roughly fifteen seconds a question for tool choices `low` made
 * identically.
 *
 * Only meaningful for a reasoning model. If `CHAT_ROUTING_MODEL` is ever
 * pointed back at a non-reasoning model (gpt-4.1-mini is in this account's
 * history), the provider ignores it.
 */
export const CHAT_REASONING_EFFORT =
  process.env.CHAT_REASONING_EFFORT ?? "low"
/**
 * The tool-group classifier (`tool-group-classifier.ts`). Small and
 * non-reasoning on purpose: it picks one to three names off a fixed list and
 * sits in front of a turn the reader is already waiting on, so its whole value
 * is being much cheaper than the 58 schemas it saves.
 *
 * gpt-4.1-mini, not gpt-4.1-nano. OpenAI retired nano: from at least
 * 2026-10-28 every call returned 404 `model_not_found`, the classifier's
 * catch turned that into "use all tools", and every Ask from the rail ran
 * on the full ~25k-token menu instead of a 9-13k one. Mini is still
 * non-reasoning (so `temperature` and `max_tokens` stay valid) and is the
 * model invoice reading already runs on. The title model below was on nano
 * too and failed the same way.
 */
export const CHAT_CLASSIFIER_MODEL =
  process.env.CHAT_CLASSIFIER_MODEL ?? "gpt-4.1-mini"

export const CHAT_TITLE_MODEL =
  process.env.CHAT_TITLE_MODEL ?? "gpt-4.1-mini"
export const CHAT_EMBEDDING_MODEL = "text-embedding-3-small"
export const CHAT_EMBEDDING_DIMS = 1536
