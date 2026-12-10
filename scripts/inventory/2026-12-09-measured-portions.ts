// scripts/inventory/2026-12-09-measured-portions.ts
//
// The owner's measured portions, drink recipes and halal links, put into the
// live data (spec: docs/superpowers/specs/2026-12-09-inventory-trim-and-explain-design.md,
// "Live data" and "Every modifier accounted for").
//
// Dry run by default: it opens a READ ONLY transaction, so a write that slipped
// into the dry-run path would fail rather than land. It prints every change as
// `before → after` and writes nothing.
//
//   node --env-file=<path to .env.local> --import tsx scripts/inventory/2026-12-09-measured-portions.ts
//   ... --json     also print the planned changes as JSON (to diff two runs)
//   ... --apply    write every change in one transaction, then dry-run again
//
// Everything is found by name inside the account that owns the three stores;
// no ids are written into this file. Running it again after --apply prints
// "nothing to change".
//
// `--apply` needs the `yieldMeasuredAt` / `yieldNote` / `yieldSpread` columns
// on CanonicalIngredient (db push), and refuses to start without them. Until
// they exist every read here selects explicitly around them.

import { PrismaPg } from "@prisma/adapter-pg"
import { Prisma, PrismaClient } from "../../src/generated/prisma/client"
import { loadEnvLocal } from "../audit/lib"

loadEnvLocal()

const APPLY = process.argv.includes("--apply")
const JSON_OUT = process.argv.includes("--json")

const STORE_NAMES = [
  "Chris N Eddys - Glendale",
  "Chris N Eddys - Hollywood",
  "Chris N Eddys - Van Nuys",
]

const TOMATO = "imported fresh tomato bulk 5x6 fresh"
const HOUSE_SAUCE = "chris & eddy's house sauce"
const PREFILLED_SAUCE_CUP = "chris & eddy's house sauce cup 1.5 oz"
const PORTION_CUP = "cup portion plastic 2 oz clear"
const PORTION_LID = "lid portion plastic 1.5, 2, 2.5 oz"
const DRINK_CUP = "greeno cup pet 20 oz c&d pet"
const DRINK_LID = "greeno lid flat with hole 20 oz pe pet"

/**
 * The crew counts bottles of house sauce. A full bottle is about 1,142 g and an
 * empty one 66-70 g, so about 1,074 g of sauce = 37.9 oz. Written the way
 * `resolveLayers` writes a layer: `qty` of `of`, `per` in recipe units (oz).
 */
const SAUCE_BOTTLES_LABEL = "Sauce bottles"
const SAUCE_BOTTLES_LAYER = { label: SAUCE_BOTTLES_LABEL, of: "oz", qty: 37.9, per: 37.9, quarters: true }

const TOMATO_MEASURE = {
  yieldFactor: 0.77,
  // Noon in Los Angeles, so the date reads 9 Dec in either time zone.
  yieldMeasuredAt: new Date("2026-12-09T12:00:00-08:00"),
  yieldSpread: 0.08,
  yieldNote:
    "Slicer test 9 Dec 2026, 18 tomatoes in two rounds: 77% usable, 17.7 g a slice, 8.7 slices a tomato. Ends and cores go in the trash.",
}

/** One line's amount, in the unit the line already uses. */
const LINE_AMOUNTS: Array<{ recipe: string; ingredient: string; quantity: number; unit: string; why: string }> = [
  { recipe: "Mod: Add Tomato", ingredient: TOMATO, quantity: 0.039, unit: "lb", why: "17.7 g" },
  { recipe: "Mod: Add Sauce", ingredient: HOUSE_SAUCE, quantity: 0.529, unit: "oz", why: "15 g" },
  { recipe: "Mod: Light Sauce", ingredient: HOUSE_SAUCE, quantity: 0.335, unit: "oz", why: "9.5 g" },
  { recipe: "Loaded", ingredient: HOUSE_SAUCE, quantity: 1.02, unit: "oz", why: "29 g (186 g − 157 g, owner 2026-12-09)" },
  { recipe: "Loaded Fries", ingredient: HOUSE_SAUCE, quantity: 1.02, unit: "oz", why: "29 g (186 g − 157 g, owner 2026-12-09)" },
  { recipe: "Mod: Loaded Plain (Cheese & Sauce Only)", ingredient: HOUSE_SAUCE, quantity: 1.02, unit: "oz", why: "29 g (186 g − 157 g, owner 2026-12-09)" },
]

const SIDE_OF_SAUCE = "Extra Chris N Eddy's Sauce"
const SIDE_OF_SAUCE_LINES = [
  { ingredient: HOUSE_SAUCE, quantity: 1.52, unit: "oz" },
  { ingredient: PORTION_CUP, quantity: 1, unit: "each" },
  { ingredient: PORTION_LID, quantity: 1, unit: "each" },
]

const DRINK_TEMPLATE = "Sprite (20 oz cup)"
// Lemonade needs no new recipe: `Minute Maid (20 oz cup)` already is it
// (2.5 fl oz `syrup lemonade` + cup + lid + straw; owner, 2026-12-09).
const NEW_DRINKS = [{ name: "Mr. Pibb (20 oz cup)", syrup: "syrup pibb xtra" }]
const SYRUP_PER_DRINK = { quantity: 2.5, unit: "fl oz" }

/** Otter menu item name → recipe, at every store where the item was sold. */
const ITEM_LINKS: Array<{ otterName: string; recipe: string }> = [
  { otterName: "Lemonade", recipe: "Minute Maid (20 oz cup)" },
  { otterName: "Mr. Pibb (20 oz cup)", recipe: "Mr. Pibb (20 oz cup)" },
  // No longer sold; its past orders count as Pibb Xtra (owner, 2026-12-09).
  { otterName: "Dr. Pepper (20 oz cup)", recipe: "Mr. Pibb (20 oz cup)" },
]

/** Otter modifier name → recipe, for every store and sku seen in orders. */
const SUB_ITEM_LINKS: Array<{ otterName: string; recipe: string }> = [
  { otterName: "Halal Meat", recipe: "Mod: Make Halal" },
  { otterName: "Make them Halal", recipe: "Mod: Make Halal" },
  { otterName: "Make the Triples Halal", recipe: "Mod: Make Halal" },
  { otterName: "+ Mr. Pibb (20 oz cup)", recipe: "Mr. Pibb (20 oz cup)" },
]

type Tx = Prisma.TransactionClient

type Ctx = {
  accountId: string
  storeName: Map<string, string>
  hasMeasureColumns: boolean
  /** recipe name → id; filled for existing recipes, and by apply as it creates them. */
  recipeIds: Map<string, string>
}

type Change = {
  section: string
  text: string
  apply: (tx: Tx, ctx: Ctx) => Promise<void>
}

type Plan = { changes: Change[]; notes: string[] }

type Line = {
  id: string
  quantity: number
  unit: string
  canonicalIngredientId: string | null
  componentRecipeId: string | null
  ingredientName: string | null
  canonicalIngredient: { name: string } | null
}

const LINE_SELECT = {
  id: true,
  quantity: true,
  unit: true,
  canonicalIngredientId: true,
  componentRecipeId: true,
  ingredientName: true,
  canonicalIngredient: { select: { name: true } },
} as const

function num(n: number | null | undefined): string {
  return n == null ? "(none)" : String(Number(n.toFixed(6)))
}

function same(a: number, b: number): boolean {
  return Math.abs(a - b) < 1e-9
}

function lineName(l: Line): string {
  return l.canonicalIngredient?.name ?? l.ingredientName ?? "(sub-recipe)"
}

async function resolveContext(tx: Tx): Promise<Ctx> {
  const stores = await tx.store.findMany({
    where: { name: { in: STORE_NAMES } },
    select: { id: true, name: true, accountId: true },
  })
  const accounts = new Set(stores.map((s) => s.accountId))
  if (stores.length !== STORE_NAMES.length || accounts.size !== 1) {
    throw new Error(
      `Expected the ${STORE_NAMES.length} stores in one account; found ${stores.length} store(s) in ${accounts.size} account(s).`,
    )
  }
  const columns = await tx.$queryRaw<Array<{ column_name: string }>>`
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'CanonicalIngredient'
      AND column_name IN ('yieldMeasuredAt', 'yieldNote', 'yieldSpread')`
  return {
    accountId: stores[0].accountId,
    storeName: new Map(stores.map((s) => [s.id, s.name])),
    hasMeasureColumns: columns.length === 3,
    recipeIds: new Map(),
  }
}

async function ingredientId(tx: Tx, ctx: Ctx, name: string): Promise<string> {
  const row = await tx.canonicalIngredient.findUnique({
    where: { accountId_name: { accountId: ctx.accountId, name } },
    select: { id: true },
  })
  if (!row) throw new Error(`No ingredient named "${name}" in the account.`)
  return row.id
}

/** The one recipe with this name in the account, or null. Two is an error. */
async function findRecipe(tx: Tx, ctx: Ctx, itemName: string) {
  const rows = await tx.recipe.findMany({
    where: { accountId: ctx.accountId, itemName },
    select: {
      id: true,
      itemName: true,
      category: true,
      ownerId: true,
      servingSize: true,
      yieldUnit: true,
      isSellable: true,
      isConfirmed: true,
      ingredients: { select: LINE_SELECT, orderBy: { createdAt: "asc" } },
    },
  })
  if (rows.length > 1) throw new Error(`${rows.length} recipes named "${itemName}"; expected one.`)
  if (rows[0]) ctx.recipeIds.set(itemName, rows[0].id)
  return rows[0] ?? null
}

async function mustFindRecipe(tx: Tx, ctx: Ctx, itemName: string) {
  const r = await findRecipe(tx, ctx, itemName)
  if (!r) throw new Error(`No recipe named "${itemName}" in the account.`)
  return r
}

function recipeIdAtApply(ctx: Ctx, name: string): string {
  const id = ctx.recipeIds.get(name)
  if (!id) throw new Error(`Recipe "${name}" has no id at apply time.`)
  return id
}

// ---------------------------------------------------------------- tomato

async function planTomato(tx: Tx, ctx: Ctx): Promise<Plan> {
  const row = await tx.canonicalIngredient.findUnique({
    where: { accountId_name: { accountId: ctx.accountId, name: TOMATO } },
    select: { id: true, yieldFactor: true },
  })
  if (!row) throw new Error(`No ingredient named "${TOMATO}".`)
  const measured = ctx.hasMeasureColumns
    ? await tx.canonicalIngredient.findUniqueOrThrow({
        where: { id: row.id },
        select: { yieldMeasuredAt: true, yieldNote: true, yieldSpread: true },
      })
    : null

  const parts: string[] = []
  const data: Prisma.CanonicalIngredientUpdateInput = {}
  if (!same(row.yieldFactor, TOMATO_MEASURE.yieldFactor)) {
    parts.push(`yieldFactor ${num(row.yieldFactor)} → ${num(TOMATO_MEASURE.yieldFactor)}`)
    data.yieldFactor = TOMATO_MEASURE.yieldFactor
  }
  const before = (v: string) => (measured ? v : "(new column)")
  if (measured?.yieldMeasuredAt?.getTime() !== TOMATO_MEASURE.yieldMeasuredAt.getTime()) {
    parts.push(
      `yieldMeasuredAt ${before(measured?.yieldMeasuredAt?.toISOString() ?? "(none)")} → ${TOMATO_MEASURE.yieldMeasuredAt.toISOString()} (9 Dec 2026)`,
    )
    data.yieldMeasuredAt = TOMATO_MEASURE.yieldMeasuredAt
  }
  if (measured?.yieldSpread == null || !same(measured.yieldSpread, TOMATO_MEASURE.yieldSpread)) {
    parts.push(`yieldSpread ${before(num(measured?.yieldSpread))} → ${num(TOMATO_MEASURE.yieldSpread)}`)
    data.yieldSpread = TOMATO_MEASURE.yieldSpread
  }
  if (measured?.yieldNote !== TOMATO_MEASURE.yieldNote) {
    parts.push(`yieldNote ${before(JSON.stringify(measured?.yieldNote ?? null))} → ${JSON.stringify(TOMATO_MEASURE.yieldNote)}`)
    data.yieldNote = TOMATO_MEASURE.yieldNote
  }
  if (parts.length === 0) return { changes: [], notes: [] }
  return {
    changes: [
      {
        section: "Tomato trim",
        text: `${TOMATO}:\n      ${parts.join("\n      ")}`,
        apply: async (t) => {
          await t.canonicalIngredient.update({ where: { id: row.id }, data, select: { id: true } })
        },
      },
    ],
    notes: [],
  }
}

// ---------------------------------------------------------------- recipe amounts

async function planLineAmounts(tx: Tx, ctx: Ctx): Promise<Plan> {
  const changes: Change[] = []
  for (const want of LINE_AMOUNTS) {
    const recipe = await mustFindRecipe(tx, ctx, want.recipe)
    const lines = recipe.ingredients.filter((l) => l.canonicalIngredient?.name === want.ingredient)
    if (lines.length !== 1) {
      throw new Error(`"${want.recipe}" has ${lines.length} "${want.ingredient}" lines; expected one.`)
    }
    const line = lines[0]
    if (line.unit !== want.unit) {
      throw new Error(`"${want.recipe}" measures ${want.ingredient} in "${line.unit}", expected "${want.unit}".`)
    }
    if (same(line.quantity, want.quantity)) continue
    changes.push({
      section: "Measured portions",
      text: `${want.recipe} · ${want.ingredient}: ${num(line.quantity)} ${line.unit} → ${num(want.quantity)} ${want.unit} (${want.why})`,
      apply: async (t) => {
        await t.recipeIngredient.update({
          where: { id: line.id },
          data: { quantity: want.quantity },
          select: { id: true },
        })
      },
    })
  }
  return { changes, notes: [] }
}

// ---------------------------------------------------------------- side of sauce

async function planSideOfSauce(tx: Tx, ctx: Ctx): Promise<Plan> {
  const recipe = await mustFindRecipe(tx, ctx, SIDE_OF_SAUCE)
  const changes: Change[] = []
  for (const line of recipe.ingredients.filter((l) => l.canonicalIngredient?.name === PREFILLED_SAUCE_CUP)) {
    changes.push({
      section: "Side of sauce",
      text: `${SIDE_OF_SAUCE}: remove ${num(line.quantity)} ${line.unit} ${PREFILLED_SAUCE_CUP} → (gone)`,
      apply: async (t) => {
        await t.recipeIngredient.delete({ where: { id: line.id }, select: { id: true } })
      },
    })
  }
  for (const want of SIDE_OF_SAUCE_LINES) {
    const found = recipe.ingredients.filter((l) => l.canonicalIngredient?.name === want.ingredient)
    if (found.length > 1) throw new Error(`"${SIDE_OF_SAUCE}" has ${found.length} "${want.ingredient}" lines.`)
    const line = found[0]
    if (line && line.unit === want.unit && same(line.quantity, want.quantity)) continue
    if (line) {
      changes.push({
        section: "Side of sauce",
        text: `${SIDE_OF_SAUCE} · ${want.ingredient}: ${num(line.quantity)} ${line.unit} → ${num(want.quantity)} ${want.unit}`,
        apply: async (t) => {
          await t.recipeIngredient.update({
            where: { id: line.id },
            data: { quantity: want.quantity, unit: want.unit },
            select: { id: true },
          })
        },
      })
      continue
    }
    const canonicalIngredientId = await ingredientId(tx, ctx, want.ingredient)
    changes.push({
      section: "Side of sauce",
      text: `${SIDE_OF_SAUCE}: (no line) → ${num(want.quantity)} ${want.unit} ${want.ingredient}`,
      apply: async (t) => {
        await t.recipeIngredient.create({
          data: { recipeId: recipe.id, canonicalIngredientId, quantity: want.quantity, unit: want.unit },
          select: { id: true },
        })
      },
    })
  }
  return { changes, notes: [] }
}

// ---------------------------------------------------------------- drink recipes

type LineSpec = {
  canonicalIngredientId: string | null
  componentRecipeId: string | null
  ingredientName: string | null
  quantity: number
  unit: string
  label: string
}

function lineKey(l: { canonicalIngredientId: string | null; componentRecipeId: string | null; quantity: number; unit: string }) {
  return `${l.canonicalIngredientId ?? ""}|${l.componentRecipeId ?? ""}|${Number(l.quantity.toFixed(6))}|${l.unit}`
}

async function planDrinkRecipes(tx: Tx, ctx: Ctx): Promise<Plan> {
  const template = await mustFindRecipe(tx, ctx, DRINK_TEMPLATE)
  const syrupLines = template.ingredients.filter((l) => l.canonicalIngredient?.name.startsWith("syrup "))
  if (syrupLines.length !== 1) throw new Error(`"${DRINK_TEMPLATE}" has ${syrupLines.length} syrup lines; expected one.`)
  const changes: Change[] = []
  const notes: string[] = []

  for (const drink of NEW_DRINKS) {
    const syrupId = await ingredientId(tx, ctx, drink.syrup)
    const want: LineSpec[] = template.ingredients.map((l) =>
      l.id === syrupLines[0].id
        ? {
            canonicalIngredientId: syrupId,
            componentRecipeId: null,
            ingredientName: null,
            quantity: SYRUP_PER_DRINK.quantity,
            unit: SYRUP_PER_DRINK.unit,
            label: drink.syrup,
          }
        : {
            canonicalIngredientId: l.canonicalIngredientId,
            componentRecipeId: l.componentRecipeId,
            ingredientName: l.ingredientName,
            quantity: l.quantity,
            unit: l.unit,
            label: lineName(l),
          },
    )
    const existing = await findRecipe(tx, ctx, drink.name)
    if (existing) {
      const have = existing.ingredients.map(lineKey).sort().join("\n")
      if (have !== want.map(lineKey).sort().join("\n")) {
        notes.push(
          `CONFLICT ${drink.name} already exists with other lines (${existing.ingredients
            .map((l) => `${num(l.quantity)} ${l.unit} ${lineName(l)}`)
            .join(", ")}); left alone.`,
        )
      }
      continue
    }
    const lineText = want.map((l) => `${num(l.quantity)} ${l.unit} ${l.label}`).join(", ")
    changes.push({
      section: "Drink recipes",
      text:
        `(no recipe) → ${drink.name} [${template.category}, sellable ${template.isSellable}, serves ${num(template.servingSize)}` +
        `${template.yieldUnit ? ` ${template.yieldUnit}` : ""}, as ${DRINK_TEMPLATE}]: ${lineText}`,
      apply: async (t, c) => {
        const created = await t.recipe.create({
          data: {
            ownerId: template.ownerId,
            accountId: c.accountId,
            itemName: drink.name,
            category: template.category,
            servingSize: template.servingSize,
            yieldUnit: template.yieldUnit,
            isSellable: template.isSellable,
            isConfirmed: template.isConfirmed,
            isAiGenerated: false,
            ingredients: {
              create: want.map((l) => ({
                canonicalIngredientId: l.canonicalIngredientId,
                componentRecipeId: l.componentRecipeId,
                ingredientName: l.ingredientName,
                quantity: l.quantity,
                unit: l.unit,
              })),
            },
          },
          select: { id: true },
        })
        c.recipeIds.set(drink.name, created.id)
      },
    })
  }
  return { changes, notes }
}

// ---------------------------------------------------------------- Otter links

/** Recipe id if it exists now, or null when this run is about to create it. */
async function targetRecipeId(tx: Tx, ctx: Ctx, name: string): Promise<string | null> {
  if (ctx.recipeIds.has(name)) return ctx.recipeIds.get(name)!
  const r = await findRecipe(tx, ctx, name)
  if (r) return r.id
  if (NEW_DRINKS.some((d) => d.name === name)) return null
  throw new Error(`No recipe named "${name}" in the account.`)
}

async function planItemLinks(tx: Tx, ctx: Ctx): Promise<Plan> {
  const names = ITEM_LINKS.map((l) => l.otterName)
  const sold = await tx.$queryRaw<Array<{ storeId: string; name: string; skus: string[] | null; n: number }>>`
    SELECT o."storeId", oi.name,
           array_agg(DISTINCT oi."skuId") FILTER (WHERE oi."skuId" IS NOT NULL) AS skus,
           count(*)::int AS n
    FROM "OtterOrderItem" oi
    JOIN "OtterOrder" o ON o.id = oi."orderId"
    JOIN "Store" s ON s.id = o."storeId"
    WHERE s."accountId" = ${ctx.accountId} AND oi.name = ANY(${names})
    GROUP BY 1, 2
    ORDER BY 2, 1`
  const existing = await tx.otterItemMapping.findMany({
    where: { store: { accountId: ctx.accountId }, otterItemName: { in: names } },
    select: { storeId: true, otterItemName: true, recipeId: true, recipe: { select: { itemName: true } } },
  })
  const changes: Change[] = []
  const notes: string[] = []
  for (const row of sold) {
    const link = ITEM_LINKS.find((l) => l.otterName === row.name)!
    const store = ctx.storeName.get(row.storeId) ?? row.storeId
    const targetId = await targetRecipeId(tx, ctx, link.recipe)
    const current = existing.find((m) => m.storeId === row.storeId && m.otterItemName === row.name)
    if (current) {
      if (current.recipeId !== targetId) {
        notes.push(`CONFLICT item "${row.name}" at ${store} already goes to "${current.recipe.itemName}", not "${link.recipe}"; left alone.`)
      } else {
        notes.push(`ALREADY item "${row.name}" at ${store} goes to "${link.recipe}".`)
      }
      continue
    }
    const skuId = row.skus && row.skus.length === 1 ? row.skus[0] : null
    changes.push({
      section: "Menu item links",
      text: `${store} · item "${row.name}" (${row.n} sold, sku ${skuId ?? "none"}): unlinked → ${link.recipe}`,
      apply: async (t, c) => {
        await t.otterItemMapping.create({
          data: { storeId: row.storeId, otterItemName: row.name, skuId, recipeId: recipeIdAtApply(c, link.recipe) },
          select: { id: true },
        })
      },
    })
  }
  return { changes, notes }
}

type SubLinkPlan = Plan & { planned: Map<string, string> }

async function planSubItemLinks(tx: Tx, ctx: Ctx): Promise<SubLinkPlan> {
  const names = SUB_ITEM_LINKS.map((l) => l.otterName)
  const seen = await tx.$queryRaw<Array<{ storeId: string; skuId: string | null; name: string; n: number }>>`
    SELECT o."storeId", si."skuId", si.name, count(*)::int AS n
    FROM "OtterOrderSubItem" si
    JOIN "OtterOrderItem" oi ON oi.id = si."orderItemId"
    JOIN "OtterOrder" o ON o.id = oi."orderId"
    JOIN "Store" s ON s.id = o."storeId"
    WHERE s."accountId" = ${ctx.accountId} AND si.name = ANY(${names})
    GROUP BY 1, 2, 3
    ORDER BY 3, 1, 2`
  const skus = [...new Set(seen.map((r) => r.skuId).filter((s): s is string => s != null))]
  const existing = await tx.otterSubItemMapping.findMany({
    where: { store: { accountId: ctx.accountId }, skuId: { in: skus } },
    select: { storeId: true, skuId: true, otterSubItemName: true, recipeId: true, recipe: { select: { itemName: true } } },
  })
  const changes: Change[] = []
  const notes: string[] = []
  /** `${storeId}|${skuId}` → recipe name, for the links this run creates. */
  const planned = new Map<string, string>()
  for (const row of seen) {
    const link = SUB_ITEM_LINKS.find((l) => l.otterName === row.name)!
    const store = ctx.storeName.get(row.storeId) ?? row.storeId
    if (!row.skuId) {
      notes.push(`SKIPPED modifier "${row.name}" at ${store}: ${row.n} use(s) arrived with no sku, which a link cannot key on.`)
      continue
    }
    const key = `${row.storeId}|${row.skuId}`
    const targetId = await targetRecipeId(tx, ctx, link.recipe)
    const current = existing.find((m) => m.storeId === row.storeId && m.skuId === row.skuId)
    const already = planned.get(key)
    if (current || already) {
      const goesTo = current ? current.recipe.itemName : already!
      const matches = current ? current.recipeId === targetId : already === link.recipe
      if (!matches) {
        notes.push(`CONFLICT modifier "${row.name}" (sku ${row.skuId}) at ${store} already goes to "${goesTo}", not "${link.recipe}"; left alone.`)
      } else if (current) {
        notes.push(`ALREADY modifier "${row.name}" (sku ${row.skuId}) at ${store} goes to "${link.recipe}".`)
      }
      continue
    }
    planned.set(key, link.recipe)
    const skuId = row.skuId
    changes.push({
      section: "Modifier links",
      text: `${store} · modifier "${row.name}" (sku ${skuId}, ${row.n} uses): unlinked → ${link.recipe}`,
      apply: async (t, c) => {
        await t.otterSubItemMapping.create({
          data: { storeId: row.storeId, skuId, otterSubItemName: row.name, recipeId: recipeIdAtApply(c, link.recipe) },
          select: { id: true },
        })
      },
    })
  }
  return { changes, notes, planned }
}

// ---------------------------------------------------------------- combo cups

/**
 * A combo whose recipe holds its own 20 oz cup + lid, while every drink the
 * customer picks in it brings its own cup + lid (fountain drinks, shakes) or
 * needs none (bottles), counts a second cup and lid on every fountain pick and
 * a stray one on every bottle. The combo's own pair comes off — but only when
 * every combo line carries a drink choice and every drink choice resolves to
 * one of those two kinds. Anything else is printed as evidence and left alone.
 */
async function planComboCups(tx: Tx, ctx: Ctx, plannedSubLinks: Map<string, string>): Promise<Plan> {
  const combos = await tx.recipe.findMany({
    where: {
      accountId: ctx.accountId,
      AND: [
        { ingredients: { some: { canonicalIngredient: { name: DRINK_CUP } } } },
        { ingredients: { some: { canonicalIngredient: { name: DRINK_LID } } } },
      ],
    },
    select: { id: true, itemName: true, ingredients: { select: LINE_SELECT } },
    orderBy: { itemName: "asc" },
  })
  const changes: Change[] = []
  const notes: string[] = []
  const cupKind = new Map<string, "cup" | "none" | "partial">()
  const kindOf = async (recipeId: string) => {
    if (!cupKind.has(recipeId)) {
      const lines = await tx.recipeIngredient.findMany({
        where: { recipeId, recipe: { accountId: ctx.accountId } },
        select: { componentRecipeId: true, canonicalIngredient: { select: { name: true } } },
      })
      const n = new Set(lines.map((l) => l.canonicalIngredient?.name))
      // A sub-recipe line could hide a cup or lid this check cannot see.
      const hasSubRecipe = lines.some((l) => l.componentRecipeId != null)
      cupKind.set(
        recipeId,
        hasSubRecipe
          ? "partial"
          : n.has(DRINK_CUP) && n.has(DRINK_LID)
            ? "cup"
            : !n.has(DRINK_CUP) && !n.has(DRINK_LID)
              ? "none"
              : "partial",
      )
    }
    return cupKind.get(recipeId)!
  }

  for (const combo of combos) {
    const [count] = await tx.$queryRaw<Array<{ lines: number; withDrink: number }>>`
      SELECT count(*)::int AS lines,
             count(*) FILTER (WHERE EXISTS (
               SELECT 1 FROM "OtterOrderSubItem" si
               WHERE si."orderItemId" = oi.id AND si."subHeader" ILIKE '%drink choice%'))::int AS "withDrink"
      FROM "OtterOrderItem" oi
      JOIN "OtterOrder" o ON o.id = oi."orderId"
      JOIN "Store" s ON s.id = o."storeId"
      JOIN "OtterItemMapping" im ON im."storeId" = o."storeId" AND im."otterItemName" = oi.name
      WHERE s."accountId" = ${ctx.accountId} AND im."recipeId" = ${combo.id}`
    if (count.withDrink === 0) continue // a drink in its own right (a shake), not a combo
    const choices = await tx.$queryRaw<
      Array<{ storeId: string; skuId: string | null; name: string; n: number; recipeId: string | null; recipeName: string | null }>
    >`
      SELECT o."storeId", si."skuId", si.name, count(*)::int AS n, sm."recipeId", r."itemName" AS "recipeName"
      FROM "OtterOrderSubItem" si
      JOIN "OtterOrderItem" oi ON oi.id = si."orderItemId"
      JOIN "OtterOrder" o ON o.id = oi."orderId"
      JOIN "Store" s ON s.id = o."storeId"
      JOIN "OtterItemMapping" im ON im."storeId" = o."storeId" AND im."otterItemName" = oi.name
      LEFT JOIN "OtterSubItemMapping" sm ON sm."storeId" = o."storeId" AND sm."skuId" = si."skuId"
      LEFT JOIN "Recipe" r ON r.id = sm."recipeId"
      WHERE s."accountId" = ${ctx.accountId} AND im."recipeId" = ${combo.id}
        AND si."subHeader" ILIKE '%drink choice%'
      GROUP BY 1, 2, 3, 5, 6`

    const byChoice = new Map<string, { n: number; goesTo: Set<string>; kinds: Set<string> }>()
    for (const c of choices) {
      let recipe = c.recipeName
      let kind: string
      if (c.recipeId) {
        kind = await kindOf(c.recipeId)
      } else {
        const plannedRecipe = c.skuId ? plannedSubLinks.get(`${c.storeId}|${c.skuId}`) : undefined
        // A drink this run creates is a copy of the template's cup, lid and straw.
        kind = plannedRecipe && NEW_DRINKS.some((d) => d.name === plannedRecipe) ? "cup" : "unlinked"
        recipe = plannedRecipe ? `${plannedRecipe} (linked by this run)` : null
      }
      const entry = byChoice.get(c.name) ?? { n: 0, goesTo: new Set(), kinds: new Set() }
      entry.n += c.n
      entry.goesTo.add(recipe ?? "(no recipe)")
      entry.kinds.add(kind)
      byChoice.set(c.name, entry)
    }

    const evidence = [...byChoice.entries()]
      .sort((a, b) => b[1].n - a[1].n)
      .map(([name, e]) => `      ${name} ×${e.n} → ${[...e.goesTo].join(" / ")} [${[...e.kinds].join("/")}]`)
    const allKinds = new Set([...byChoice.values()].flatMap((e) => [...e.kinds]))
    const clean =
      count.lines === count.withDrink &&
      allKinds.has("cup") &&
      [...allKinds].every((k) => k === "cup" || k === "none")
    const header =
      `${combo.itemName}: ${count.lines} line(s) sold, ${count.withDrink} with a drink choice. ` +
      `Drink choices ([cup] = its recipe holds the 20 oz cup + lid, [none] = holds neither):`
    notes.push(`EVIDENCE ${header}\n${evidence.join("\n")}`)
    if (!clean) {
      notes.push(`AMBIGUOUS ${combo.itemName}: not every line/choice resolves cleanly; its cup + lid are left alone.`)
      continue
    }
    for (const line of combo.ingredients.filter((l) => [DRINK_CUP, DRINK_LID].includes(l.canonicalIngredient?.name ?? ""))) {
      changes.push({
        section: "Combo cups",
        text: `${combo.itemName}: remove its own ${num(line.quantity)} ${line.unit} ${lineName(line)} → (gone; the drink picked carries it)`,
        apply: async (t) => {
          await t.recipeIngredient.delete({ where: { id: line.id }, select: { id: true } })
        },
      })
    }
  }
  return { changes, notes }
}

// ---------------------------------------------------------------- inventory boxes

/** One layer as stored, for printing before → after. */
function showLayer(l: unknown): string {
  return JSON.stringify(l)
}

async function planInventoryBoxes(tx: Tx, ctx: Ctx): Promise<Plan> {
  const items = await tx.countItem.findMany({
    where: { accountId: ctx.accountId, canonicalIngredient: { name: HOUSE_SAUCE } },
    select: { id: true, area: true, layers: true },
    orderBy: { area: "asc" },
  })
  if (items.length === 0) throw new Error(`No count item for "${HOUSE_SAUCE}" in the account.`)
  const changes: Change[] = []
  const notes: string[] = []
  for (const item of items) {
    const where = `${HOUSE_SAUCE} (${item.area})`
    const layers = Array.isArray(item.layers) ? (item.layers as Array<Record<string, unknown>>) : []
    const idx = layers.findIndex((l) => l && typeof l === "object" && l.label === SAUCE_BOTTLES_LABEL)
    if (idx < 0) {
      notes.push(`CONFLICT ${where} has no "${SAUCE_BOTTLES_LABEL}" layer; left alone.`)
      continue
    }
    const current = layers[idx]
    const done =
      current.unsized !== true &&
      current.of === SAUCE_BOTTLES_LAYER.of &&
      current.qty === SAUCE_BOTTLES_LAYER.qty &&
      current.per === SAUCE_BOTTLES_LAYER.per &&
      current.quarters === SAUCE_BOTTLES_LAYER.quarters
    if (done) {
      notes.push(`ALREADY ${where} counts "${SAUCE_BOTTLES_LABEL}" as ${SAUCE_BOTTLES_LAYER.qty} oz in quarters.`)
      continue
    }
    if (current.unsized !== true || current.per !== 0) {
      notes.push(`CONFLICT ${where} "${SAUCE_BOTTLES_LABEL}" is not the unsized layer this expects (${showLayer(current)}); left alone.`)
      continue
    }
    const next = layers.map((l, i) => (i === idx ? { ...SAUCE_BOTTLES_LAYER } : l))
    changes.push({
      section: "Inventory boxes",
      text: `${where} layer ${idx + 1}:\n      ${showLayer(current)}\n      → ${showLayer(SAUCE_BOTTLES_LAYER)}`,
      apply: async (t) => {
        await t.countItem.update({
          where: { id: item.id },
          data: { layers: next as Prisma.InputJsonValue },
          select: { id: true },
        })
      },
    })
  }
  return { changes, notes }
}

// ---------------------------------------------------------------- run

async function buildPlan(tx: Tx): Promise<{ ctx: Ctx; plan: Plan }> {
  const ctx = await resolveContext(tx)
  const parts: Plan[] = []
  parts.push(await planTomato(tx, ctx))
  parts.push(await planLineAmounts(tx, ctx))
  parts.push(await planSideOfSauce(tx, ctx))
  parts.push(await planDrinkRecipes(tx, ctx))
  parts.push(await planItemLinks(tx, ctx))
  const sub = await planSubItemLinks(tx, ctx)
  parts.push(sub)
  parts.push(await planComboCups(tx, ctx, sub.planned))
  parts.push(await planInventoryBoxes(tx, ctx))
  return {
    ctx,
    plan: { changes: parts.flatMap((p) => p.changes), notes: parts.flatMap((p) => p.notes) },
  }
}

function printPlan(plan: Plan, ctx: Ctx, heading: string): void {
  console.log(`\n${heading}`)
  console.log(`account ${ctx.accountId} (${[...ctx.storeName.values()].join(", ")})`)
  console.log(`measurement columns on CanonicalIngredient: ${ctx.hasMeasureColumns ? "present" : "not yet pushed"}`)
  let section = ""
  plan.changes.forEach((c) => {
    if (c.section !== section) {
      section = c.section
      console.log(`\n## ${section}`)
    }
    console.log(`  - ${c.text}`)
  })
  if (plan.notes.length) {
    console.log("\n## Notes (no change made from these)")
    for (const n of plan.notes) console.log(`  ${n}`)
  }
  if (plan.changes.length === 0) console.log("\nnothing to change")
  const conflicts = plan.notes.filter((n) => n.startsWith("CONFLICT") || n.startsWith("AMBIGUOUS")).length
  console.log(`\nSUMMARY changes=${plan.changes.length} conflicts=${conflicts}`)
  if (JSON_OUT) {
    console.log(JSON.stringify({ changes: plan.changes.map((c) => ({ section: c.section, text: c.text })), notes: plan.notes }, null, 2))
  }
}

const TX_OPTIONS = { timeout: 180_000, maxWait: 30_000 }

async function dryRun(prisma: PrismaClient, heading: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`
    const [ro] = await tx.$queryRaw<Array<{ transaction_read_only: string }>>`SHOW transaction_read_only`
    if (ro?.transaction_read_only !== "on") throw new Error("Dry run could not open a read-only transaction.")
    const { ctx, plan } = await buildPlan(tx)
    printPlan(plan, ctx, heading)
  }, TX_OPTIONS)
}

async function apply(prisma: PrismaClient): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const { ctx, plan } = await buildPlan(tx)
    if (!ctx.hasMeasureColumns) {
      throw new Error("yieldMeasuredAt / yieldNote / yieldSpread are not on CanonicalIngredient yet; push the schema first.")
    }
    printPlan(plan, ctx, "APPLYING")
    for (const change of plan.changes) await change.apply(tx, ctx)
    const after = await buildPlan(tx)
    if (after.plan.changes.length > 0) {
      throw new Error(`After applying, ${after.plan.changes.length} change(s) still planned; rolled back.`)
    }
  }, TX_OPTIONS)
  try {
    const { bumpClosedGeneration } = await import("../../src/lib/cache/closed-range")
    await bumpClosedGeneration()
    console.log("\nsaved figures for past days retired (closed-range generation bumped)")
  } catch (e) {
    console.log(`\ncould not bump the closed-range cache (${(e as Error).message}); saved figures expire within 6 h`)
  }
}

async function main(): Promise<void> {
  const connectionString = process.env.DATABASE_URL
  if (!connectionString) throw new Error("DATABASE_URL is required")
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString, ssl: true }) })
  try {
    if (APPLY) {
      await apply(prisma)
      await dryRun(prisma, "DRY RUN after apply (read-only)")
    } else {
      await dryRun(prisma, "DRY RUN (read-only; nothing is written)")
    }
  } finally {
    await prisma.$disconnect()
  }
}

main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
