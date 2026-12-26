import { prisma } from "@/lib/prisma"
import type { RepeatRule } from "./repeats"
import { dayToDb, dbToDay, type CheckKindName } from "./time"

export type RepeatTask = RepeatRule & {
  id: string
  storeId: string
  kind: CheckKindName
  en: string
  es: string | null
  photoRequired: boolean
}

/** The repeating tasks of these stores that could be on a list between two days. Ask `isDue` for each day. */
export async function loadRepeats(w: ({ accountId: string; storeIds?: string[] } | { accountId?: undefined; storeIds: string[] }) & { kind?: CheckKindName; fromDay: string; toDay?: string }): Promise<RepeatTask[]> {
  const rows = await prisma.checkRepeat.findMany({
    where: {
      ...(w.storeIds ? { storeId: { in: w.storeIds } } : {}),
      ...(w.accountId ? { store: { accountId: w.accountId } } : {}),
      ...(w.kind ? { kind: w.kind } : {}),
      ...(w.toDay ? { startsOn: { lte: dayToDb(w.toDay) } } : {}),
      OR: [{ endsOn: null }, { endsOn: { gt: dayToDb(w.fromDay) } }],
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, storeId: true, kind: true, text: true, lang: true, translation: true, photoRequired: true, weekdays: true, monthDay: true, startsOn: true, endsOn: true },
  })
  return rows.map((r) => ({
    id: r.id,
    storeId: r.storeId,
    kind: r.kind as CheckKindName,
    en: r.lang === "es" ? (r.translation ?? r.text) : r.text,
    es: r.lang === "es" ? r.text : r.translation,
    photoRequired: r.photoRequired,
    weekdays: r.weekdays,
    monthDay: r.monthDay,
    startsOn: dbToDay(r.startsOn),
    endsOn: r.endsOn ? dbToDay(r.endsOn) : null,
  }))
}
