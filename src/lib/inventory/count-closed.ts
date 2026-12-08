/**
 * What a save or a finish is told when the count was already finished. On its
 * own so a client component can compare against it without importing the
 * count's server code.
 */
export const COUNT_CLOSED = "This inventory is already finished"

/** What an owner's count action answers when nobody, or nobody with owner access, is signed in. */
export const OWNER_SIGNED_OUT = "You need to be signed in as an owner"

/**
 * What a save is told when the item no longer holds what the phone thought
 * it did: someone else counted it in between. Nothing is written.
 */
export const COUNT_MOVED = "Someone else just changed this item. This is what it has now. Yours was not saved."
