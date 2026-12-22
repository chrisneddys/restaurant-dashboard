import { prisma } from "@/lib/prisma"
import { getAccountStores } from "@/lib/account-stores"
import { classify, guardSection, lazy, type StreamedSections } from "@/lib/counter/adapters/types"
import type { SectionData } from "@/lib/counter/section-data"
import { shortStoreName } from "@/lib/checks/names"
import { clockLabel, dayLabel, dbToDay, todayLA } from "@/lib/checks/time"
import { personHref, storeDayHref } from "@/lib/counter/links"
import { loadAccountCrew, resolvePerson } from "@/lib/counter/adapters/person-read"
import { writeUpPhotoUrl } from "@/lib/counter/write-up-photo"
import {
  loadPersonRecord, loadPersonWriteUps, loadWriteUpRows, personOf, readAttachments, type PersonRecord,
} from "@/lib/counter/adapters/write-up-read"
import {
  nextStep, stepLabel, summarizeWriteUps, writeUpSentence, type WriteUpAttachment, type WriteUpRow, type WriteUpSummary,
} from "@/lib/counter/write-ups"

/** The write-ups pages: the list, one write-up, and the form. Every read is filtered by `accountId`. */

/* ── The list ─────────────────────────────────────────────────────────── */

export type WriteUpsData = { rows: WriteUpRow[]; summary: WriteUpSummary; store: string | null; today: string }
export type WriteUpsSections = { list: SectionData<WriteUpsData> }

export function getWriteUpsSectionPromises(input: { accountId: string; storeId: string | null; now: Date }): StreamedSections<WriteUpsSections> {
  return {
    list: lazy(() =>
      guardSection(
        classify(async () => {
          const today = todayLA(input.now)
          const [rows, stores] = await Promise.all([
            loadWriteUpRows(input.accountId, input.storeId),
            input.storeId === null ? [] : getAccountStores(input.accountId),
          ])
          const store = stores.find((s) => s.id === input.storeId)
          return { rows, summary: summarizeWriteUps(rows, today), store: store ? shortStoreName(store.name) : null, today }
        }, { retryAction: "writeUps.list" }),
        "writeUps.list",
      ),
    ),
  }
}

/* ── One write-up ─────────────────────────────────────────────────────── */

export type WriteUpRecordData = {
  id: string
  person: string
  first: string
  /** Null once their crew row is gone and Harri does not know them. */
  personHref: string | null
  /** For "Write them up again". */
  crewMemberId: string | null
  storeId: string
  store: string
  day: string
  dayText: string
  dayHref: string
  reason: string
  step: string
  sentence: string
  details: string
  reportedBy: string
  writtenAt: string
  signedAt: string | null
  /** Which wording this is; the signature is refused if it has changed since. */
  version: string
  signature: string | null
  photoUrl: string | null
  attachments: WriteUpAttachment[]
  /** "Final warning", or null when a final one is already on file. */
  next: string | null
  record: WriteUpRow[]
}
export type WriteUpRecordSections = { record: SectionData<WriteUpRecordData> }

const at = (d: Date) => `${dayLabel(todayLA(d))} at ${clockLabel(d)}`

export function getWriteUpSectionPromises(input: { accountId: string; id: string }): StreamedSections<WriteUpRecordSections> {
  return {
    record: lazy(() =>
      guardSection(
        classify(async () => {
          const w = await prisma.writeUp.findFirst({
            where: { id: input.id, accountId: input.accountId },
            include: { store: { select: { name: true } } },
          })
          if (!w) return null
          const who = w.crewMemberId ? await resolvePerson(input.accountId, w.crewMemberId) : null
          const record = await loadPersonWriteUps(
            input.accountId,
            who ? personOf(who) : { harriUserId: w.harriUserId, name: w.personName, crewIds: w.crewMemberId ? [w.crewMemberId] : [] },
          )
          const day = dbToDay(w.happenedOn)
          const first = w.personName.split(" ")[0]
          // Newest first, so the first write-up is the last row.
          const place = record.findIndex((r) => r.id === w.id)
          const upTo = place < 0 ? [w] : record.slice(place)
          const next = nextStep(upTo.map((r) => r.step))
          return {
            id: w.id,
            person: w.personName,
            first,
            personHref: w.crewMemberId ? personHref(w.crewMemberId) : w.harriUserId !== null ? personHref(`harri-${w.harriUserId}`) : null,
            crewMemberId: w.crewMemberId,
            storeId: w.storeId,
            store: shortStoreName(w.store.name),
            day,
            dayText: dayLabel(day),
            dayHref: storeDayHref(w.storeId, day),
            reason: w.reason,
            step: w.step,
            sentence: writeUpSentence({ first, reason: w.reason, day: dayLabel(day), nth: upTo.length, signed: w.signedAt !== null }),
            details: w.details,
            reportedBy: w.reportedBy,
            writtenAt: at(w.createdAt),
            signedAt: w.signedAt ? at(w.signedAt) : null,
            version: w.updatedAt.toISOString(),
            signature: w.signature,
            photoUrl: w.photoKey ? writeUpPhotoUrl(w.photoKey) : null,
            attachments: readAttachments(w.attachments),
            next: next ? stepLabel(next) : null,
            record,
          }
        }, { retryAction: "writeUps.record", isEmpty: (d) => d === null, emptyReason: "gone" }) as Promise<SectionData<WriteUpRecordData>>,
        "writeUps.record",
      ),
    ),
  }
}

/* ── The form ─────────────────────────────────────────────────────────── */

export type WriteUpFormData = {
  /** One line per crew row: the same person at two stores is written up at the one it happened at. */
  people: Array<{ id: string; name: string; store: string; active: boolean }>
  personId: string | null
  record: PersonRecord | null
  editing: {
    id: string
    day: string
    reason: string
    details: string
    step: string
    photoKey: string | null
    photoUrl: string | null
    attachments: WriteUpAttachment[]
  } | null
  today: string
}
export type WriteUpFormSections = { form: SectionData<WriteUpFormData> }

export function getWriteUpFormSectionPromises(input: {
  accountId: string
  person: string | null
  edit: string | null
  now: Date
}): StreamedSections<WriteUpFormSections> {
  const { accountId } = input
  return {
    form: lazy(() =>
      guardSection(
        classify(async () => {
          const today = todayLA(input.now)
          const [crew, w] = await Promise.all([
            loadAccountCrew(accountId),
            // A signed write-up is locked: it opens as a record, never in the form.
            input.edit === null ? null : prisma.writeUp.findFirst({ where: { id: input.edit, accountId, signedAt: null } }),
          ])
          if (input.edit !== null && !w) return null
          const people = crew.map((c) => ({ id: c.id, name: c.name, store: c.store, active: c.active }))
          let personId = w ? w.crewMemberId : null
          if (!w && input.person) personId = (await resolvePerson(accountId, input.person))?.crew[0]?.id ?? null
          return {
            people,
            personId,
            record: personId ? await loadPersonRecord(accountId, personId, today) : null,
            editing: w
              ? {
                  id: w.id,
                  day: dbToDay(w.happenedOn),
                  reason: w.reason,
                  details: w.details,
                  step: w.step,
                  photoKey: w.photoKey,
                  photoUrl: w.photoKey ? writeUpPhotoUrl(w.photoKey) : null,
                  attachments: readAttachments(w.attachments),
                }
              : null,
            today,
          }
        }, { retryAction: "writeUps.form", isEmpty: (d) => d === null, emptyReason: "gone" }) as Promise<SectionData<WriteUpFormData>>,
        "writeUps.form",
      ),
    ),
  }
}
