import { CHANGE_CLOSED, CHANGE_NOT_SENT, CHANGE_SETUP } from "@/lib/inventory/count-changes"
import { COUNT_CLOSED, COUNT_MOVED, OWNER_SIGNED_OUT } from "@/lib/inventory/count-closed"
import { WEEK_DONE } from "@/lib/inventory/count-week-text"

/**
 * Every refusal the inventory's server side can send to its screens, by
 * name. The server answers in English (an older phone mid-shift shows the
 * string as sent); the screens look the string up here and say it from their
 * own text table, in the page's language (`COUNT_TEXT[lang].refusals`, one
 * entry per name below, held to that by a test). Pure, so a client component
 * can import it.
 *
 * A route or an action that can refuse takes its words from here. A string
 * written in place at the point of refusal is a string the Spanish page shows
 * in English.
 */
export const REFUSALS = {
  linkGone: "This link is no longer in use.",
  notThrough: "That didn't come through. Try again.",
  pinTimedOut: "Your PIN has timed out. Enter it again.",
  pinDigits: "Enter all 4 digits.",
  pinLocked: "Too many wrong PINs. Wait 10 minutes and try again.",
  saveFailed: "That didn't save. Try again.",
  finishFailed: "That didn't finish. Try again.",
  tryAgain: "That didn't work. Try again.",
  /** The rate limiter's own words (`rate-limit.ts`). */
  tooMany: "Too many requests. Please try again later.",
  notYours: "That inventory isn't on your account",
  itemGone: "That item isn't on your inventory list",
  storeGone: "That store isn't on your account",
  setupChanged: "This item's setup changed. Reload and enter it again",
  needOne: "Enter at least one item first",
  closed: COUNT_CLOSED,
  moved: COUNT_MOVED,
  weekDone: WEEK_DONE,
  changeClosed: CHANGE_CLOSED,
  changeNotSent: CHANGE_NOT_SENT,
  changeSetup: CHANGE_SETUP,
  ownerSignedOut: OWNER_SIGNED_OUT,
  /** The two below carry a name; `refusalOf` knows them by their ending or beginning. */
  noUnit: "has no recipe unit yet",
  pinNotOn: "That PIN isn't switched on for inventory",
} as const

export type Refusal = keyof typeof REFUSALS

/** "<ingredient> has no recipe unit yet" */
export const noUnitText = (ingredient: string) => `${ingredient} ${REFUSALS.noUnit}`
/** "That PIN isn't switched on for inventory at <store>. Ask your manager." */
export const pinNotOnText = (store: string) => `${REFUSALS.pinNotOn} at ${store}. Ask your manager.`

/** Which refusal a server string is, if it is one of these. */
export function refusalOf(error: string): Refusal | null {
  const said = error.trim()
  if (!said) return null
  for (const [name, text] of Object.entries(REFUSALS) as Array<[Refusal, string]>) {
    if (name !== "noUnit" && name !== "pinNotOn" && text === said) return name
  }
  if (said.endsWith(REFUSALS.noUnit)) return "noUnit"
  if (said.startsWith(REFUSALS.pinNotOn)) return "pinNotOn"
  return null
}
