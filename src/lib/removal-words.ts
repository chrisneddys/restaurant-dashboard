/**
 * How a "Remove …" / "No …" modifier is recognised and what it takes off.
 * Pure, so food cost (`cogs-materializer.ts`, in dollars) and bought versus
 * sold (`counter/bought-vs-sold.ts`, in amounts) read one rule.
 */

/** "Mod: Remove Cheese" → "cheese"; null when the recipe is not a removal. */
export function removalWord(recipeName: string): string | null {
  const m = /^\s*mod:\s*(?:remove|no)\s+(.+?)\s*$/i.exec(recipeName)
  return m ? m[1].toLowerCase() : null
}

/**
 * The removal's word as a WHOLE word, singular or plural: "pickles" matches
 * "pickle chips", "fries" matches "fries", and "ice" does not match "rice" nor
 * "ham" "hamburger". A substring test credited all of those.
 */
export function removalWordPattern(token: string): RegExp {
  const escape = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const stems = new Set(
    [token, token.replace(/s$/, ""), token.replace(/es$/, "")].filter((w) => w.length > 1),
  )
  const alt = [...stems].map(escape).join("|")
  return new RegExp(`\\b(?:${alt})(?:es|s)?\\b`, "i")
}
