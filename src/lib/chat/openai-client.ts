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
 * Same change as draft PR #410.
 */
export const CHAT_ROUTING_MODEL =
  process.env.CHAT_ROUTING_MODEL ?? "gpt-5.4-mini"

/**
 * THE FAST LANE — one streamed call that answers from the business brief
 * (`src/lib/chat/fast-lane/`). Speed is the whole point, so it runs with
 * reasoning OFF.
 *
 * gpt-5.4-mini with `reasoning.effort: "none"`. OpenAI's model page
 * (developers.openai.com/api/docs/models/gpt-5.4-mini, read 2026-12-20 via
 * Context7) lists "Reasoning.effort supports: none (default), low, medium,
 * high and xhigh". gpt-5.4-nano supports the same and is cheaper, but its
 * page marks it "Status: Deprecated" (snapshot gpt-5.4-nano-2026-03-17), and
 * a default that is about to be shut down is how Ask went down on
 * 2026-12-19. Switch with one env var: `CHAT_FAST_MODEL=gpt-5.4-nano`.
 */
export const CHAT_FAST_MODEL = process.env.CHAT_FAST_MODEL ?? "gpt-5.4-mini"

/** `none` = no hidden reasoning before the first token. Overridable for a benchmark. */
export const CHAT_FAST_REASONING_EFFORT = (process.env.CHAT_FAST_REASONING_EFFORT ?? "none") as
  | "none"
  | "minimal"
  | "low"
  | "medium"

/**
 * The fast lane is on unless `CHAT_FAST_LANE=off`. Off sends every question
 * through the tool loop, exactly as before the lane existed.
 */
export function fastLaneEnabled(): boolean {
  return (process.env.CHAT_FAST_LANE ?? "on").toLowerCase() !== "off"
}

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
 * How hard the routing model thinks on the step that WRITES a Quick answer:
 * the step after its look-ups have come back, where what is left is filing
 * the verdict and figures and writing two sentences from rows it already
 * holds. `none`: that is the fast lane's job description, and the fast lane
 * has done it with reasoning off since it shipped. Choosing the look-ups (the
 * first step) keeps `CHAT_REASONING_EFFORT`, and Careful keeps its own effort
 * on every step.
 *
 * Why: measured live 2026-12-20, a looked-up answer took 6.3 s (escalated)
 * and 9.1 to 9.8 s (tool loop), nearly all of it two model steps that each
 * thought before writing. The owner's limit is 5 s.
 *
 * NOT timed against OpenAI from a session (no route to api.openai.com). The
 * numbers the answer prints are still checked against what the look-ups
 * returned (`verify-numbers`). To go back: `CHAT_WRITE_REASONING_EFFORT=low`.
 */
export const CHAT_WRITE_REASONING_EFFORT =
  process.env.CHAT_WRITE_REASONING_EFFORT ?? "none"
/**
 * The tool-group classifier (`tool-group-classifier.ts`) and the conversation
 * title (`auto-title.ts`): two small calls that pick a few words off a fixed
 * list or write a 3-6 word title.
 *
 * gpt-5.4-mini with reasoning OFF — the same model the fast lane runs on, not
 * gpt-4.1-mini. OpenAI's deprecations page lists gpt-4.1-mini as deprecated
 * with a shutdown date of 2027-01-14 (read 2026-12-20 via Context7), and a
 * default that is about to be shut down is how Ask went down on 2026-12-19
 * (gpt-5-mini) and on 2026-10-28 (gpt-4.1-nano: every classifier call 404'd
 * into "use all tools"). gpt-5.4-mini's model page: "Reasoning.effort
 * supports: none (default), low, medium, high and xhigh".
 *
 * A GPT-5-family model is a reasoning model, and the Chat Completions
 * reference says `max_tokens` "is not compatible with o-series models" and
 * the guides say to drop `temperature` unless effort is `none` — so the two
 * calls build their sampling parameters through `smallCallParams`, which
 * sends `max_completion_tokens` + `reasoning_effort: "none"` (no temperature)
 * to a reasoning model and the old `max_tokens` + `temperature` to anything
 * else, so pointing either env var back at a 4.1 model still works.
 *
 * The classifier no longer blocks the tool loop (see the route), so its
 * latency is not on the reader's path.
 */
export const CHAT_CLASSIFIER_MODEL =
  process.env.CHAT_CLASSIFIER_MODEL ?? "gpt-5.4-mini"

export const CHAT_TITLE_MODEL =
  process.env.CHAT_TITLE_MODEL ?? "gpt-5.4-mini"

/** True for a model that takes `reasoning_effort` and rejects `max_tokens`. */
export function isReasoningModel(model: string): boolean {
  return /^(gpt-5|o\d)/.test(model)
}

/**
 * Sampling parameters for a short, non-thinking Chat Completions call on
 * `model` — see the note above `CHAT_CLASSIFIER_MODEL`.
 */
export function smallCallParams(
  model: string,
  maxOutputTokens: number,
  temperature: number,
):
  | { max_completion_tokens: number; reasoning_effort: "none" }
  | { max_tokens: number; temperature: number } {
  return isReasoningModel(model)
    ? { max_completion_tokens: maxOutputTokens, reasoning_effort: "none" }
    : { max_tokens: maxOutputTokens, temperature }
}
export const CHAT_EMBEDDING_MODEL = "text-embedding-3-small"
export const CHAT_EMBEDDING_DIMS = 1536
