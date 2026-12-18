import "server-only"
import { Prisma } from "@/generated/prisma/client"
import { FRIES_UPGRADE_HEADER, FRIES_UPGRADE_PATTERN_SQL, PACKS, SLIDER_TOPPINGS_HEADER, norm } from "@/lib/pack-toppings"

/**
 * The same rule as a SQL expression, for queries that sum uses in the
 * database. Pass the column references for the parent item's name, the
 * add-on's name and the add-on's group header.
 */
export function packToppingMultiplierSql(cols: {
  parentName: Prisma.Sql
  subName: Prisma.Sql
  subHeader: Prisma.Sql
}): Prisma.Sql {
  const parent = Prisma.sql`lower(btrim(${cols.parentName}))`
  const header = Prisma.sql`lower(btrim(coalesce(${cols.subHeader}, '')))`
  const name = Prisma.sql`btrim(${cols.subName})`
  const isFries = Prisma.sql`(${header} = ${norm(FRIES_UPGRADE_HEADER)} OR (${header} = '' AND ${name} ~* ${FRIES_UPGRADE_PATTERN_SQL}))`
  const isSlider = Prisma.sql`(${header} = ${norm(SLIDER_TOPPINGS_HEADER)} OR (${header} = '' AND NOT ${name} ~* ${FRIES_UPGRADE_PATTERN_SQL}))`
  const whens = PACKS.map(
    (p) => Prisma.sql`WHEN ${parent} = ${norm(p.name)} THEN (CASE WHEN ${isFries} THEN ${p.fries}::int WHEN ${isSlider} THEN ${p.sliders}::int ELSE 1 END)`,
  )
  return Prisma.sql`(CASE ${Prisma.join(whens, " ")} ELSE 1 END)`
}
