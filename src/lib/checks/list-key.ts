import type { CheckKindName } from "./time"

/** "<store>-night": how one store's list is named on the Checklists page and in its address. */
export const listKey = (storeId: string, kind: CheckKindName) => `${storeId}-${kind === "EVENING" ? "night" : "morning"}`
