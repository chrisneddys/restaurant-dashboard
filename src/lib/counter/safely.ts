import { unstable_rethrow } from "next/navigation"

/** What a page says when a save never reached the server. */
export const NOT_SENT = "The connection dropped, so this may not have saved. Check your signal and try again."

/** An action's error as the end of a sentence: some come with their full stop, some without. */
export const sentence = (error: string) => `${error.replace(/\.$/, "")}.`

/**
 * Calls a server action from a form, and answers like one when the call never
 * gets there.
 *
 * An action returns `{ ok: false, error }` for anything that goes wrong on the
 * server, but a dropped connection rejects instead. Inside a transition React
 * hands that to the page's error screen, which replaced the form and lost what
 * was typed (#463). This turns it into the answer the form already shows.
 * A redirect the action asked for is not a failure and goes on its way.
 */
export async function safely<T extends { ok: boolean }>(work: () => Promise<T>): Promise<T | { ok: false; error: string }> {
  try {
    return await work()
  } catch (err) {
    unstable_rethrow(err)
    console.warn("[save] the request did not reach the server", err)
    return { ok: false, error: NOT_SENT }
  }
}
