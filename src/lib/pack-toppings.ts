/**
 * How many times one rung add-on is really used on a delivery pack.
 *
 * In store, a combo rings a topping once per slider: "2 Slider Combo" carries
 * two "Add Sauce" lines (1.99 on average over 24,920 lines, prod 2026-12-06).
 * The delivery packs below do not. The customer picks toppings once for the
 * whole pack and Otter sends one line with quantity 1 (never more than one per
 * line, over 17,000 lines), while the kitchen puts that topping on every slider
 * in the box. Counting the line once left a Triple Pack's sauce, lettuce and
 * the rest at a third of what was used.
 *
 * So, on these packs only:
 *  - a slider topping (or a removal, "Remove Cheese") counts once per slider;
 *  - a fries upgrade ("Loaded", "Add Cheese") counts once per fries, which is
 *    two on the Family Box and one elsewhere;
 *  - anything else counts once.
 *
 * The counts are stated here, not read off the recipe: the recipe nests
 * (Family Box = two 2 Slider Combos) and this is also needed in SQL. A new pack
 * is one line (`container-packaging.ts` keeps its own list of what each item
 * holds, for boxes; it covers in-store combos too, so the two are not merged).
 * "2 Grilled Cheeses and Fries" is deliberately absent: the owner
 * confirmed (2026-12-06) grilled cheeses do not get slider toppings.
 *
 * Every reader of order add-ons that turns a rung line into uses goes through
 * this file, so food cost, the add-on counts and the order page cannot
 * disagree: `packToppingMultiplier` in TypeScript, `packToppingMultiplierSql`
 * (`pack-toppings-sql.ts`) in raw SQL, both built from `PACKS`. The SQL half
 * lives in its own file because it imports the Prisma client, and browser code
 * reaches this file through the Inventory figures.
 */
export const PACKS: ReadonlyArray<{ name: string; sliders: number; fries: number }> = [
  { name: "2 Sliders and Fries", sliders: 2, fries: 1 },
  { name: "2 Triples and Fries", sliders: 2, fries: 1 },
  { name: "The Triple Pack", sliders: 3, fries: 1 },
  { name: "The Family Box", sliders: 4, fries: 2 },
]

/** Otter's group header for the fries upgrades. */
export const FRIES_UPGRADE_HEADER = "Upgrade Your Fries"
/** Otter's group header for the slider toppings. */
export const SLIDER_TOPPINGS_HEADER = "Add Toppings (Meat & Cheese Base)"

/**
 * About one line in seven arrives with no group header. On the packs those are
 * the same eleven names the headed lines carry, and only these are fries
 * upgrades; every other headerless line on a pack is a slider topping.
 */
const FRIES_UPGRADE_PATTERN = "^(?:loaded\\b.*|add cheese)$"
const FRIES_UPGRADE_NAME = new RegExp(FRIES_UPGRADE_PATTERN, "i")
/** The same pattern in Postgres's dialect: its word end is `\M`, and it has no `(?:`. */
export const FRIES_UPGRADE_PATTERN_SQL = FRIES_UPGRADE_PATTERN.replace("(?:", "(").replace("\\b", "\\M")

export const norm = (s: string | null | undefined) => (s ?? "").trim().toLowerCase()

const PACK_BY_NAME = new Map(PACKS.map((p) => [norm(p.name), p]))

type PackAddOnKind = "slider" | "fries" | "other"

/** Which part of the pack an add-on line belongs to. */
export function packAddOnKind(subName: string, subHeader: string | null | undefined): PackAddOnKind {
  const header = norm(subHeader)
  if (header === norm(FRIES_UPGRADE_HEADER)) return "fries"
  if (header === norm(SLIDER_TOPPINGS_HEADER)) return "slider"
  if (header !== "") return "other"
  return FRIES_UPGRADE_NAME.test(subName.trim()) ? "fries" : "slider"
}

/**
 * What to multiply one add-on line's quantity by. 1 for every parent that is
 * not a listed pack, so in-store combos and single items are untouched.
 */
export function packToppingMultiplier(
  parentName: string | null | undefined,
  subName: string,
  subHeader: string | null | undefined,
): number {
  const pack = PACK_BY_NAME.get(norm(parentName))
  if (!pack) return 1
  const kind = packAddOnKind(subName, subHeader)
  return kind === "slider" ? pack.sliders : kind === "fries" ? pack.fries : 1
}
