import { shortStoreName } from "@/lib/checks/names"
import { z } from "zod"
import { findRecords } from "@/lib/counter/adapters/find"
import { loadAccountCrew, loadPersonActivity, resolvePerson } from "@/lib/counter/adapters/person-read"
import { loadPersonWriteUps, personOf } from "@/lib/counter/adapters/write-up-read"
import { shiftFlags } from "@/lib/counter/person-plain"
import { fullName, personKeysOf } from "@/lib/counter/write-ups"
import { businessDay } from "@/lib/counter/business-date"
import { addDays, CHECK_LABEL } from "@/lib/checks/time"
import { dateRangeSchema, parseDateRange } from "./_shared"
import { shiftClock, shortName } from "./crew"
import type { ChatTool } from "./types"

/**
 * One person, and one record by name.
 *
 * `getPerson` reads what the person's own page reads (`person-read.ts`), so
 * the chat and that page never tell two stories about one shift. Names go to
 * the model as first name and last initial, like the crew look-up. Write-ups
 * are counted and dated, never quoted: what one says stays on its own page.
 */

const personParams = z
  .object({
    name: z.string().min(2).max(60).describe("The person's name as the owner said it: a first name, or first and last."),
    dateRange: dateRangeSchema
      .optional()
      .describe("Inclusive days, up to 62. Omit for the last 28 days plus the next 7 of schedule."),
  })
  .strict()

const PAST_DAYS = 28
const NEXT_DAYS = 7
const MAX_DAYS = 62

type PersonResult =
  | { found: false; note: string; didYouMean?: Array<{ personId: string; name: string; stores: string[] }> }
  | {
      found: true
      personId: string
      name: string
      active: boolean
      stores: string[]
      from: string
      to: string
      scheduledHours: number
      shifts: Array<{ storeId: string; date: string; start: string; end: string; hours: number; flags: string[] }>
      checks: Array<{ storeId: string; date: string; check: string; tasksDone: number; notes: number; leftUndone: string[] }>
      writeUps: { count: number; latest: string | null }
      note: string
    }

const fold = (s: string) => s.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/[^\p{L}\p{N} ]/gu, "").replace(/\s+/g, " ").trim()

/** The people a typed name could mean, one entry each however many stores they work at. */
async function peopleNamed(accountId: string, name: string, prisma: Parameters<typeof getPerson.execute>[1]["prisma"]) {
  const crew = await loadAccountCrew(accountId)
  const keys = personKeysOf(crew.map((c) => ({ harriUserId: c.harriUserId, personName: c.name, crewMemberId: c.id })))
  const people = new Map<string, { id: string; name: string; stores: string[]; active: boolean }>()
  crew.forEach((c, i) => {
    const was = people.get(keys[i])
    if (was) {
      was.stores.push(shortStoreName(c.store))
      was.active ||= c.active
    } else people.set(keys[i], { id: c.id, name: c.name, stores: [shortStoreName(c.store)], active: c.active })
  })
  // Scheduled in Harri and never put on a crew list.
  const listed = new Set(crew.flatMap((c) => (c.harriUserId === null ? [] : [c.harriUserId])))
  for (const e of await prisma.harriEmployee.findMany({
    where: { store: { accountId } },
    select: { userId: true, firstName: true, lastName: true, store: { select: { name: true } } },
  })) {
    if (listed.has(e.userId) || people.has(`h${e.userId}`)) continue
    people.set(`h${e.userId}`, { id: `harri-${e.userId}`, name: fullName(e.firstName, e.lastName), stores: [shortStoreName(e.store.name)], active: true })
  }

  const all = [...people.values()]
  const want = fold(name)
  const words = want.split(" ")
  const exact = all.filter((p) => fold(p.name) === want)
  if (exact.length > 0) return exact
  // Each word starts a word of their name: "maria g" is Maria Garcia.
  return all.filter((p) => words.every((w) => fold(p.name).split(" ").some((n) => n.startsWith(w))))
}

const short = (name: string) => {
  const [first, ...rest] = name.split(" ")
  return shortName(first, rest.at(-1))
}

export const getPerson: ChatTool<typeof personParams, PersonResult> = {
  name: "getPerson",
  description:
    "Everything on file about one person who works at the stores: their shifts (start, end, scheduled hours), late or missed clock-ins and clock-outs, the cleaning checks they worked on and what was left undone, which stores, and how many write-ups. Use for 'how many hours is Maria scheduled', 'was Jose late this week', 'when does Ana work next', 'tell me about David'. When several people share the name it returns them to choose from.",
  parameters: personParams,
  async execute(args, ctx) {
    const today = businessDay(new Date())
    const from = args.dateRange?.from ?? addDays(today, -(PAST_DAYS - 1))
    const to = args.dateRange?.to ?? addDays(today, NEXT_DAYS)
    const span = parseDateRange({ from, to })
    if ((span.to.getTime() - span.from.getTime()) / 86_400_000 >= MAX_DAYS) throw new Error(`dateRange is limited to ${MAX_DAYS} days for one person`)

    const matches = await peopleNamed(ctx.accountId, args.name, ctx.prisma)
    if (matches.length === 0) return { found: false, note: `Nobody named ${args.name} is on a crew list or in Harri.` }
    const working = matches.filter((m) => m.active)
    const one = matches.length === 1 ? matches[0] : working.length === 1 ? working[0] : null
    if (!one) {
      return {
        found: false,
        note: "More than one person has this name. Name them and ask which one.",
        didYouMean: matches.slice(0, 8).map((m) => ({ personId: m.id, name: short(m.name), stores: m.stores })),
      }
    }
    const person = await resolvePerson(ctx.accountId, one.id)
    if (!person) return { found: false, note: `Nobody named ${args.name} is on a crew list or in Harri.` }

    const [did, writeUps] = await Promise.all([
      loadPersonActivity({ accountId: ctx.accountId, person, fromDay: from, toDay: to }),
      loadPersonWriteUps(ctx.accountId, personOf(person)),
    ])
    return {
      found: true,
      personId: person.id,
      name: short(person.name),
      active: one.active,
      stores: one.stores,
      from,
      to,
      scheduledHours: Math.round((did.shifts.reduce((t, s) => t + s.minutes, 0) / 60) * 10) / 10,
      shifts: did.shifts.map((s) => ({
        storeId: s.storeId,
        date: s.day,
        start: shiftClock(new Date(s.start)),
        end: shiftClock(new Date(s.end)),
        hours: Math.round((s.minutes / 60) * 10) / 10,
        flags: shiftFlags(did.punches.filter((p) => p.day === s.day && p.storeId === s.storeId)).words,
      })),
      checks: did.checks.map((c) => ({
        storeId: c.storeId,
        date: c.day,
        check: CHECK_LABEL[c.kind].en,
        tasksDone: c.done,
        notes: c.notes,
        leftUndone: c.missed,
      })),
      writeUps: { count: writeUps.length, latest: writeUps[0]?.day ?? null },
      note: "Hours are scheduled, not worked: Harri gives worked hours by role only. A flag is what Harri recorded; it does not say whether it was fixed later. Items left undone belong to the whole check, not to this person.",
    }
  },
}

const findParams = z
  .object({
    text: z.string().min(2).max(60).describe("A name or number as typed: '903819', 'Sysco', 'american cheese', 'Maria'."),
  })
  .strict()

type FindResult = { records: Array<{ recordKind: string; id?: string; personId?: string; title: string; detail: string; amount: string }> }

export const findRecord: ChatTool<typeof findParams, FindResult> = {
  name: "findRecord",
  description:
    "Finds the invoice, vendor, item, person or order behind a name or a number, the same search the dashboard's own search box runs. Use when the owner says 'open…', 'find…' or gives a bare number or name and it is not clear what kind of thing it is. The answer links to whatever it returns.",
  parameters: findParams,
  async execute(args, ctx) {
    const groups = await findRecords(ctx.accountId, args.text)
    return {
      records: groups.flatMap((g) =>
        g.rows.map((r) => {
          const at = r.key.indexOf(":")
          const recordKind = r.key.slice(0, at)
          const row = { recordKind, detail: r.sub, amount: r.end }
          // A person leaves here as first name and last initial, and their id
          // stays with the app (`forModel` drops `personId`).
          return recordKind === "person"
            ? { ...row, personId: r.key.slice(at + 1), title: short(r.title) }
            : { ...row, id: r.key.slice(at + 1), title: r.title }
        }),
      ),
    }
  },
}
