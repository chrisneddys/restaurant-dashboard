import { getAccountStores } from "@/lib/account-stores"
import { DEFAULT_TEMPLATES } from "@/lib/checks/defaults"
import { listKey } from "@/lib/checks/list-key"
import { shortStoreName } from "@/lib/checks/names"
import type { RepeatDays } from "@/lib/checks/repeats"
import { loadRepeats } from "@/lib/checks/repeats-read"
import { ensureCheckSetup } from "@/lib/checks/setup"
import { CHECK_KINDS, CHECK_LABEL, todayLA, WINDOW_SELECT, type CheckKindName } from "@/lib/checks/time"
import type { SectionData } from "@/lib/counter/section-data"
import { prisma } from "@/lib/prisma"
import { classify, guardSection, type StreamedSections } from "./types"

/**
 * Store checks › Checklists: every store's Night and Morning list at once, so
 * the page moves between them in the browser with no trip to the server.
 *
 * One round of reads: the stores, the checks, their sections, their tasks and
 * the repeating tasks go out together (flat queries, each filtered by `accountId`) and are
 * put together here, instead of Prisma's one-after-another includes.
 */

export type EditorItem = {
  id: string
  en: string
  es: string
  photoRequired: boolean
  /** How-to steps, one per line; "" when none. */
  helpEn: string
  helpEs: string
  /** Reference photo storage keys, in order. */
  helpPhotos: string[]
  /** Crew tick each step on the list; the task ticks itself after the last. */
  helpTicks: boolean
}
export type EditorSection = {
  id: string
  nameEn: string
  nameEs: string
  /** Off: hidden from crew, tasks kept. */
  enabled: boolean
  items: EditorItem[]
}
/** A holiday's three columns: off, its own hours (due set), or the usual hours (due null). */
export type HolidayFields = {
  thanksgivingOff: boolean
  thanksgivingOpensMin: number | null
  thanksgivingDueMin: number | null
  christmasOff: boolean
  christmasOpensMin: number | null
  christmasDueMin: number | null
}
export type EditorTemplate = HolidayFields & {
  /** Names this list on the page: `listKey` (lib/checks/list-key.ts). */
  key: string
  storeId: string
  /** "Van Nuys". */
  storeName: string
  kind: CheckKindName
  label: string
  /** Crew can see the list from here. */
  opensAtMin: number
  /** Submit unlocks here. */
  submitFromMin: number
  /** Submit locks here. */
  dueAtMin: number
  /** Empty, or seven due times, Sunday first. */
  dueByWeekday: number[]
  graceMin: number
  enabled: boolean
  sections: EditorSection[]
}
export type EditorRepeat = RepeatDays & { id: string; storeId: string; kind: CheckKindName; en: string; photoRequired: boolean }
export type ChecklistsData = {
  /** The business day now, "YYYY-MM-DD", for the holidays' dates. */
  today: string
  stores: Array<{ id: string; name: string }>
  /** Each store's lists, Night first. */
  lists: EditorTemplate[]
  /** Tasks on certain days only, oldest first. They save on their own, not with a list. */
  repeats: EditorRepeat[]
}
export type ChecklistsSections = { checklists: SectionData<ChecklistsData> }

export async function loadChecklists(accountId: string, now: Date): Promise<ChecklistsData | null> {
  const mine = { store: { accountId, isActive: true } }
  const readTemplates = () =>
    Promise.all([
      prisma.checkTemplate.findMany({ where: mine, select: { id: true, storeId: true, kind: true, enabled: true, ...WINDOW_SELECT } }),
      prisma.checkSection.findMany({
        where: { template: mine },
        orderBy: { position: "asc" },
        select: { id: true, templateId: true, nameEn: true, nameEs: true, enabled: true },
      }),
      prisma.checkItem.findMany({
        where: { section: { template: mine } },
        orderBy: { position: "asc" },
        select: { id: true, sectionId: true, textEn: true, textEs: true, photoRequired: true, helpEn: true, helpEs: true, helpPhotos: true, helpTicks: true },
      }),
    ])
  const today = todayLA(now)
  const [stores, first, repeats] = await Promise.all([getAccountStores(accountId), readTemplates(), loadRepeats({ accountId, fromDay: today })])
  if (stores.length === 0) return null

  // Only a store still short of its code or a list is set up (and the lists
  // read again); once every store has them this costs nothing.
  const unfinished = stores.filter((s) => !s.checkCode || first[0].filter((t) => t.storeId === s.id).length < DEFAULT_TEMPLATES.length)
  let rows = first
  if (unfinished.length > 0) {
    await Promise.all(unfinished.map((s) => ensureCheckSetup(s.id)))
    rows = await readTemplates()
  }
  const [templates, sections, items] = rows

  const itemsOf = groupBy(items, (i) => i.sectionId)
  const sectionsOf = groupBy(sections, (s) => s.templateId)
  return {
    today,
    // One stopped from tomorrow on is still on today's list, but there is nothing left to change.
    repeats: repeats.filter((r) => r.endsOn === null).map(({ id, storeId, kind, en, photoRequired, weekdays, monthDay }) => ({ id, storeId, kind, en, photoRequired, weekdays, monthDay })),
    stores: stores.map((s) => ({ id: s.id, name: shortStoreName(s.name) })),
    lists: stores.flatMap((store) =>
      // Night first: the list owners change most.
      [...CHECK_KINDS].reverse().flatMap((kind): EditorTemplate[] => {
        const t = templates.find((x) => x.storeId === store.id && x.kind === kind)
        if (!t) return []
        return [{
          key: listKey(store.id, kind),
          storeId: store.id,
          storeName: shortStoreName(store.name),
          kind,
          label: CHECK_LABEL[kind].en,
          opensAtMin: t.opensAtMin,
          submitFromMin: t.submitFromMin ?? t.opensAtMin,
          dueAtMin: t.dueAtMin,
          dueByWeekday: t.dueByWeekday,
          graceMin: t.graceMin,
          enabled: t.enabled,
          thanksgivingOff: t.thanksgivingOff,
          thanksgivingOpensMin: t.thanksgivingOpensMin,
          thanksgivingDueMin: t.thanksgivingDueMin,
          christmasOff: t.christmasOff,
          christmasOpensMin: t.christmasOpensMin,
          christmasDueMin: t.christmasDueMin,
          sections: (sectionsOf.get(t.id) ?? []).map((s) => ({
            id: s.id,
            nameEn: s.nameEn,
            nameEs: s.nameEs ?? "",
            enabled: s.enabled,
            items: (itemsOf.get(s.id) ?? []).map((i) => ({
              id: i.id,
              en: i.textEn,
              es: i.textEs ?? "",
              photoRequired: i.photoRequired,
              helpEn: i.helpEn ?? "",
              helpEs: i.helpEs ?? "",
              helpPhotos: i.helpPhotos,
              helpTicks: i.helpTicks,
            })),
          })),
        }]
      }),
    ),
  }
}

function groupBy<T>(rows: T[], keyOf: (row: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>()
  for (const r of rows) {
    const k = keyOf(r)
    const list = out.get(k)
    if (list) list.push(r)
    else out.set(k, [r])
  }
  return out
}

export function getChecklistsSectionPromises(opts: { accountId: string }): StreamedSections<ChecklistsSections> {
  return {
    checklists: guardSection(
      classify(() => loadChecklists(opts.accountId, new Date()), {
        retryAction: "checks.checklists",
        isEmpty: (d) => d === null,
        emptyReason: "no_stores",
      }) as Promise<SectionData<ChecklistsData>>,
      "checks.checklists",
    ),
  }
}
