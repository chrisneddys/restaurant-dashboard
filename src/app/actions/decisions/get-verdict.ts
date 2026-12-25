import { after } from "next/server"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { VERDICT_NARRATION_VERSION, generateVerdictLine } from "@/lib/decision-verdict-llm"
import {
  composeVerdict,
  isNarratable,
  verdictInputsHash,
  type VerdictFacts,
} from "@/lib/decisions/verdict-copy"

/**
 * The verdict sentence for one scope on one day.
 *
 * /dashboard/decisions is server-rendered, so a naive implementation would buy
 * a completion on every page load — including every refresh after committing a
 * decision. `DecisionVerdict` keys the sentence on (scope, date) alongside the
 * hash of the facts it was written from, so it re-costs only when a figure the
 * page actually displays has moved: once a day, and again after an hourly sync
 * that moved today's forecast, so the sentence never quotes this morning's
 * figure beside the updated one.
 *
 * Every failure path here degrades to the deterministic sentence rather than
 * propagating. A cache that cannot be read is a cost problem, never a reason
 * for the page to lose its masthead.
 */
export async function getVerdictLine(input: {
  facts: VerdictFacts
  storeId: string | null
  /** The reader's account — the tenancy boundary the cache key carries. */
  accountId: string
  /** YYYY-MM-DD, the view's asOf. */
  asOf: string
  userId?: string | null
}): Promise<{ line: string; model: string | null }> {
  const { facts, storeId, accountId, asOf, userId } = input

  /*
   * Nothing to narrate, so nothing is asked. See `isNarratable`: a week with
   * no forecast, no action and no briefing gave the model an empty block and
   * it invented a sentence about closing the books late. Returning the
   * composer's line here is both the honest answer and one completion not
   * bought — and it deliberately precedes the cache read, so a hallucination
   * already stored under today's key is not served either.
   */
  if (!isNarratable(facts)) {
    return { line: composeVerdict(facts), model: null }
  }

  // The portfolio view has no store; see the migration note on why this is a
  // real column rather than a nullable storeId in the unique index.
  //
  // PER ACCOUNT. The portfolio key was the bare "ALL", shared by every
  // account, so one account's portfolio sentence — its figures — could be
  // served to another's Decisions page on the same day. A store id is
  // already unique to one account; the portfolio key now carries the
  // account. Old "ALL" rows are simply never read again (one day's worth).
  const scopeKey = verdictScopeKey(storeId, accountId)
  const asOfDate = new Date(`${asOf}T00:00:00Z`)
  /*
   * BOTH HALVES: the facts, and the words we asked for.
   *
   * A stored completion is a function of the facts, the prompt and the model.
   * Keying on the facts alone meant a prompt rewrite reached nobody until the
   * date rolled over — see `VERDICT_NARRATION_VERSION`, which is that other
   * half and moves whenever the instructions or the model do.
   */
  const inputsHash = `${verdictInputsHash(facts)}.${VERDICT_NARRATION_VERSION}`

  try {
    const cached = await prisma.decisionVerdict.findUnique({
      where: { scopeKey_asOfDate: { scopeKey, asOfDate } },
    })
    if (cached && cached.inputsHash === inputsHash) {
      return { line: cached.line, model: cached.model }
    }
  } catch (err) {
    logger.error("[decision-verdict] cache read failed:", err)
    return { line: composeVerdict(facts), model: null }
  }

  /*
   * NOT ON THE PAGE'S CRITICAL PATH. The completion took up to its 20 s timeout
   * and every Decisions section waited on this view, so the first load of each
   * day (and every load after a figure moved) waited on the model. Now the page
   * gets the deterministic sentence at once and the completion is bought after
   * the response is sent (`after`), stored under the same key, and shown on the
   * next load.
   */
  after(async () => {
    try {
      const result = await generateVerdictLine(facts, { storeId, userId })
      await prisma.decisionVerdict.upsert({
        where: { scopeKey_asOfDate: { scopeKey, asOfDate } },
        create: {
          scopeKey,
          storeId,
          asOfDate,
          inputsHash,
          line: result.line,
          model: result.model,
        },
        update: { inputsHash, line: result.line, model: result.model },
      })
    } catch (err) {
      // Worth knowing about — an un-writable cache means every view pays again —
      // but the page already has a correct sentence.
      logger.error("[decision-verdict] background narration failed:", err)
    }
  })

  return { line: composeVerdict(facts), model: null }
}

/** The cache key for a verdict: the store, or the account's portfolio view. */
export function verdictScopeKey(storeId: string | null, accountId: string): string {
  return storeId ?? `ALL:${accountId}`
}
