/**
 * What a save or a finish is told when the count was already finished. On its
 * own so a client component can compare against it without importing the
 * count's server code.
 */
export const COUNT_CLOSED = "This inventory is already finished"

/** What an owner's count action answers when nobody, or nobody with owner access, is signed in. */
export const OWNER_SIGNED_OUT = "You need to be signed in as an owner"
