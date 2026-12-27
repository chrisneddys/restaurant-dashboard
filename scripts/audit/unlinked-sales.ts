// scripts/audit/unlinked-sales.ts
//
// Daily list of sales (menu items and modifiers, last 7 days) that reach no
// recipe, so a new menu button can't go uncounted quietly. "Linked" follows
// Bought vs sold (adapters/bought-vs-sold.ts, loadUseInputs): an item is linked
// when an OtterItemMapping exists for (store, name) or exactly one recipe in
// the account has that name (case/space-insensitive); a modifier is linked when
// an OtterSubItemMapping exists for (store, skuId). Cancelled orders are left out.
//
// A report, not a failure: exits 0, errors included (logged to stderr and the summary). In CI it
// prints only how many there are per store; the names and amounts are for a run on your own machine.
//
// Run standalone: npx tsx scripts/audit/unlinked-sales.ts

import "../../src/lib/usage/script-meter-register" // usage counts; keep first
import fs from "fs"
import { loadEnvLocal } from "./lib"

loadEnvLocal()

const DAYS = 7
const CANCELED_STATUS = "OFO_STATUS_CANCELED"

async function main(): Promise<void> {
  const { prisma } = await import("../../src/lib/prisma")
  const { Prisma } = await import("../../src/generated/prisma/client")
  const { unlinkedSales } = await import("../../src/lib/counter/unlinked-sales")

  const stores = await prisma.store.findMany({
    where: { isActive: true },
    select: { id: true, name: true, accountId: true },
    orderBy: { name: "asc" },
  })
  const accountIds = [...new Set(stores.map((s) => s.accountId))]

  const since = new Date()
  since.setUTCHours(0, 0, 0, 0)
  since.setUTCDate(since.getUTCDate() - DAYS)

  type Row = { kind: "item" | "addOn"; name: string; store: string; qty: number; linked: boolean }
  const rows: Row[] = []

  for (const accountId of accountIds) {
    const accountStores = stores.filter((s) => s.accountId === accountId)
    const storeIds = accountStores.map((s) => s.id)
    const storeName = new Map(accountStores.map((s) => [s.id, s.name]))

    const [recipes, itemLinks, addOnLinks] = await Promise.all([
      prisma.recipe.findMany({ where: { accountId }, select: { itemName: true } }),
      prisma.otterItemMapping.findMany({ where: { store: { accountId } }, select: { storeId: true, otterItemName: true } }),
      prisma.otterSubItemMapping.findMany({ where: { store: { accountId } }, select: { storeId: true, skuId: true } }),
    ])
    const itemLinked = new Set(itemLinks.map((m) => `${m.storeId}|${m.otterItemName}`))
    const addOnLinked = new Set(addOnLinks.map((m) => `${m.storeId}|${m.skuId}`))
    // Same rule as Bought vs sold: a recipe name two recipes share links nothing.
    const recipeNameCount = new Map<string, number>()
    for (const r of recipes) {
      const k = r.itemName.trim().toLowerCase()
      recipeNameCount.set(k, (recipeNameCount.get(k) ?? 0) + 1)
    }

    const ownStore = Prisma.sql`JOIN "Store" st ON st."id" = o."storeId" AND st.${Prisma.raw('"accountId"')} = ${accountId}`
    const live = Prisma.sql`o."storeId" = ANY(${storeIds})
      AND o."referenceTimeLocal" >= ${since}::timestamp
      AND o."orderStatus" IS DISTINCT FROM ${CANCELED_STATUS}`

    const [items, addOns] = await Promise.all([
      prisma.$queryRaw<{ storeId: string; name: string; qty: number }[]>`
        SELECT o."storeId" AS "storeId", i."name" AS name, SUM(i."quantity")::float AS qty
        FROM "OtterOrder" o
        ${ownStore}
        JOIN "OtterOrderItem" i ON i."orderId" = o."id"
        WHERE ${live}
        GROUP BY 1, 2`,
      prisma.$queryRaw<{ storeId: string; skuId: string | null; name: string; qty: number }[]>`
        SELECT o."storeId" AS "storeId", s."skuId" AS "skuId", s."name" AS name,
               SUM(s."quantity" * i."quantity")::float AS qty
        FROM "OtterOrder" o
        ${ownStore}
        JOIN "OtterOrderItem" i ON i."orderId" = o."id"
        JOIN "OtterOrderSubItem" s ON s."orderItemId" = i."id"
        WHERE ${live}
        GROUP BY 1, 2, 3`,
    ])

    for (const r of items) {
      rows.push({
        kind: "item",
        name: r.name,
        store: storeName.get(r.storeId) ?? r.storeId,
        qty: Number(r.qty),
        linked: itemLinked.has(`${r.storeId}|${r.name}`) || recipeNameCount.get(r.name.trim().toLowerCase()) === 1,
      })
    }
    for (const r of addOns) {
      rows.push({
        kind: "addOn",
        name: r.name,
        store: storeName.get(r.storeId) ?? r.storeId,
        qty: Number(r.qty),
        linked: r.skuId != null && addOnLinked.has(`${r.storeId}|${r.skuId}`),
      })
    }
  }

  const out = unlinkedSales(rows)
  const lines: string[] = [`### Sales that reach no recipe — last ${DAYS} days`, ""]
  if (out.length === 0) {
    lines.push("Every sold item and modifier reaches a recipe.")
  } else if (process.env.CI) {
    lines.push("| Store | Not linked |", "| --- | ---: |")
    const perStore = new Map<string, number>()
    for (const r of out) for (const s of r.stores) perStore.set(s, (perStore.get(s) ?? 0) + 1)
    for (const [store, n] of [...perStore].sort()) lines.push(`| ${store} | ${n} |`)
    lines.push("", "Run scripts/audit/unlinked-sales.ts on your own machine for the names.")
  } else {
    lines.push("| Name | Kind | Stores | Qty |", "| --- | --- | --- | ---: |")
    for (const r of out) {
      lines.push(`| ${r.name.replace(/\|/g, "\\|")} | ${r.kind === "item" ? "menu item" : "modifier"} | ${r.stores.join(", ")} | ${r.qty} |`)
    }
  }
  const text = lines.join("\n")
  console.log(text)
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, text + "\n")
}

main()
  .catch((e) => {
    console.error(e)
    const msg = `### Sales that reach no recipe\n\nThe audit could not run: ${e instanceof Error ? e.message : String(e)}\n`
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, msg)
  })
  .finally(async () => {
    try {
      const { prisma } = await import("../../src/lib/prisma")
      await prisma.$disconnect()
    } catch {
      // nothing to disconnect
    }
  })
