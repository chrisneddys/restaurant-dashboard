import { prisma } from "@/lib/prisma"
import { loadNotBuying } from "@/lib/inventory/not-buying"
import type { CrewSection } from "./crew"
import { crewHelp } from "./help"
import { extraSectionName } from "./message-types"
import { isPrepOfPaused } from "./paused-tasks"
import { isDue } from "./repeats"
import { loadRepeats } from "./repeats-read"
import { dayToDb, type CheckKindName } from "./time"

/** The section the owner's extra tasks for one day are on (named in message-types.ts). */
export const EXTRA_SECTION_ID = "extra"

/**
 * A check's list as it stands now: sections in order, each with its tasks,
 * empty and switched-off sections left out, and so is the prep of an item the
 * store is not buying for now. Tasks the owner added for `day`
 * in the conversation, and repeating tasks that fall on it, come first, in a
 * section of their own; from there they are ticked, counted, missed and emailed like any other task.
 */
export async function loadSections(storeId: string, kind: CheckKindName, day: string): Promise<CrewSection[]> {
  const [tpl, once, repeats, notBuying] = await Promise.all([
    loadTemplate(storeId, kind),
    loadExtras(storeId, kind, day),
    loadRepeats({ storeIds: [storeId], kind, fromDay: day, toDay: day }),
    loadNotBuying({ storeIds: [storeId] }),
  ])
  const extras = [
    ...once,
    ...repeats.filter((r) => isDue(r, day)).map((r) => ({ id: r.id, en: r.en, es: r.es, photoRequired: r.photoRequired, help: null })),
  ]
  const sections = (tpl?.sections ?? [])
    .map((s) => ({ ...s, items: s.items.filter((i) => !isPrepOfPaused(i.textEn, notBuying.names(storeId))) }))
    .filter((s) => s.items.length > 0)
    .map((s) => ({
      id: s.id,
      en: s.nameEn,
      es: s.nameEs,
      items: s.items.map((i) => ({ id: i.id, en: i.textEn, es: i.textEs, photoRequired: i.photoRequired, help: crewHelp(i) })),
    }))
  return extras.length > 0 ? [{ id: EXTRA_SECTION_ID, ...extraSectionName(kind), items: extras }, ...sections] : sections
}

async function loadExtras(storeId: string, kind: CheckKindName, day: string): Promise<CrewSection["items"]> {
  const rows = await prisma.checkMessage.findMany({
    where: { storeId, kind, businessDate: dayToDb(day), extra: true, deletedAt: null },
    select: { id: true, text: true, lang: true, translation: true, photoRequired: true },
    orderBy: { createdAt: "asc" },
  })
  return rows.map((m) => ({
    id: m.id,
    en: m.lang === "es" ? (m.translation ?? m.text) : m.text,
    es: m.lang === "es" ? m.text : m.translation,
    photoRequired: m.photoRequired,
    help: null,
  }))
}

function loadTemplate(storeId: string, kind: CheckKindName) {
  return prisma.checkTemplate.findUnique({
    where: { storeId_kind: { storeId, kind } },
    select: {
      sections: {
        where: { enabled: true },
        orderBy: { position: "asc" },
        select: {
          id: true, nameEn: true, nameEs: true,
          items: { orderBy: { position: "asc" }, select: { id: true, textEn: true, textEs: true, photoRequired: true, helpEn: true, helpEs: true, helpPhotos: true, helpTicks: true } },
        },
      },
    },
  })
}
