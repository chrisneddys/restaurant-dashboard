import { prisma } from "@/lib/prisma"
import { addDays, dbToDay } from "@/lib/checks/time"
import { shortStoreName } from "@/lib/checks/names"
import { knownRecords } from "@/lib/counter/person-plain"
import { loadPersonActivity, resolvePerson, type Person } from "@/lib/counter/adapters/person-read"
import { isFullName, nextStep, personKeysOf, stepLabel, type WriteUpAttachment, type WriteUpRow, type WriteUpStep } from "@/lib/counter/write-ups"

/** How many write-ups the list reads. Far past what three stores write in years. */
const MAX_ROWS = 1000
/** How far back "What the app already knows" looks. */
export const KNOWN_DAYS = 21

const ROW_SELECT = {
  id: true, storeId: true, crewMemberId: true, harriUserId: true, personName: true, happenedOn: true, reason: true, details: true,
  step: true, signedAt: true, store: { select: { name: true } },
} as const

type DbRow = {
  id: string; storeId: string; crewMemberId: string | null; harriUserId: number | null; personName: string; happenedOn: Date
  reason: string; details: string; step: string; signedAt: Date | null; store: { name: string }
}

function toRow(r: DbRow, personKey: string): WriteUpRow {
  const line = r.details.replace(/\s+/g, " ").trim()
  return {
    id: r.id,
    personKey,
    person: r.personName,
    storeId: r.storeId,
    store: shortStoreName(r.store.name),
    day: dbToDay(r.happenedOn),
    reason: r.reason,
    what: line.length > 90 ? `${line.slice(0, 88).trimEnd()}…` : line,
    step: r.step,
    signed: r.signedAt !== null,
  }
}

/** Every write-up on the account (or one store), newest first. */
export async function loadWriteUpRows(accountId: string, storeId: string | null): Promise<WriteUpRow[]> {
  const rows = await prisma.writeUp.findMany({
    where: { accountId, ...(storeId ? { storeId } : {}) },
    select: ROW_SELECT,
    orderBy: [{ happenedOn: "desc" }, { createdAt: "desc" }],
    take: MAX_ROWS,
  })
  const keys = personKeysOf(rows)
  return rows.map((r, i) => toRow(r, keys[i]))
}

export const personOf = (p: Person) => ({ harriUserId: p.harriUserId, name: p.name, crewIds: p.crew.map((c) => c.id) })

/** One person's write-ups across every store on the account, newest first. */
export async function loadPersonWriteUps(
  accountId: string,
  person: { harriUserId: number | null; name: string; crewIds: string[] },
): Promise<WriteUpRow[]> {
  const rows = await prisma.writeUp.findMany({
    where: {
      accountId,
      OR: [
        { crewMemberId: { in: person.crewIds } },
        ...(person.harriUserId === null ? [] : [{ harriUserId: person.harriUserId }]),
        // Their crew row may be gone since. A first name alone could be anyone's.
        ...(isFullName(person.name) ? [{ crewMemberId: null, harriUserId: null, personName: { equals: person.name, mode: "insensitive" as const } }] : []),
      ],
    },
    select: ROW_SELECT,
    orderBy: [{ happenedOn: "desc" }, { createdAt: "desc" }],
    take: 50,
  })
  return rows.map((r) => toRow(r, "one"))
}

/** What the form shows once a person is picked. */
export type PersonRecord = {
  first: string
  known: WriteUpAttachment[]
  writeUps: WriteUpRow[]
  /** The step that comes after what is on file. Null after a final warning. */
  next: WriteUpStep | null
  /** "The last one was verbal, so written is the next step." */
  advice: string
}

export function adviceFor(writeUps: readonly WriteUpRow[]): { next: WriteUpStep | null; advice: string } {
  const next = nextStep(writeUps.map((w) => w.step))
  if (writeUps.length === 0) return { next, advice: "This would be their first write-up." }
  if (next === null) return { next, advice: "They already have a final warning." }
  const last = stepLabel(writeUps.find((w) => w.step === (next === "final" ? "written" : "verbal"))?.step ?? "").toLowerCase()
  return { next, advice: `They already have a ${last}, so ${stepLabel(next).toLowerCase()} is the next step.` }
}

export async function loadKnown(accountId: string, person: Person, today: string): Promise<WriteUpAttachment[]> {
  return knownRecords(await loadPersonActivity({ accountId, person, fromDay: addDays(today, -KNOWN_DAYS), toDay: today }))
}

export async function loadPersonRecord(accountId: string, crewId: string, today: string): Promise<PersonRecord | null> {
  const person = await resolvePerson(accountId, crewId)
  if (!person) return null
  const [known, writeUps] = await Promise.all([
    loadKnown(accountId, person, today),
    loadPersonWriteUps(accountId, personOf(person)),
  ])
  return { first: person.first, known, writeUps, ...adviceFor(writeUps) }
}

/** The stored Json back to its shape; anything else in it is dropped. */
export function readAttachments(value: unknown): WriteUpAttachment[] {
  if (!Array.isArray(value)) return []
  return value.filter(
    (a): a is WriteUpAttachment =>
      typeof a === "object" && a !== null && typeof a.id === "string" && typeof a.label === "string" &&
      typeof a.sub === "string" && typeof a.href === "string" && a.href.startsWith("/dashboard/"),
  )
}

