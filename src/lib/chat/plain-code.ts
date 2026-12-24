import { FOOD_COST } from "@/lib/counter/words"
import { MENU_GROUP } from "@/lib/counter/page-words"

/** Codes the lookups return, as an owner reads them. One map, so the same code never has two words. */
const WORDS: Record<string, string> = {
  ...MENU_GROUP,
  // Waste patterns: what the inventories show, never who did it.
  insufficient_data: "Too few inventories to tell",
  stable_within_noise: "Nothing unusual",
  systematic_overuse: "Using more than the recipes say",
  systematic_underuse: "Using less than the recipes say",
  expiry_driven: "Going bad before it is used",
  theft_or_unrecorded: "Used but not recorded",
  improving: "Getting better",
  // How sure a price test is.
  high: "Sure",
  medium: "Fairly sure",
  low: "Not sure",
  no_signal: "Can't tell",
  // Alerts.
  CRITICAL: "Urgent",
  WATCH: "Worth a look",
  INFO: "For your information",
  // What a forecast is of.
  REVENUE: "Sales",
  MENU_ITEM: "Items sold",
  INVENTORY: "Inventory",
  BUSY_HOURS: "Orders by hour",
  FOOD_COST,
}

/** A code as words. One nobody has worded yet loses its underscores and capitals, never its meaning. */
export function plainCode(code: string): string {
  if (Object.hasOwn(WORDS, code)) return WORDS[code]
  const t = code.replace(/_/g, " ").trim().toLowerCase()
  return t ? t[0].toUpperCase() + t.slice(1) : ""
}
