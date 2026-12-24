import { addDays, weekdayOf } from "./time"
import { shortDay } from "@/lib/counter/when"
import { isWeakPin } from "./pin-rules"

/**
 * The people on Crew & PINs, as the page holds them, and the small sums the
 * page does on them in the browser: who the search finds, who comes first,
 * which PINs are free. Pure, so both the adapter and the page use it.
 */

/** One person's place at one store. The PIN belongs to the store. */
export type CrewSpot = {
  crewId: string
  storeId: string
  store: string
  pin: string | null
  active: boolean
  canCount: boolean
  offReason: string | null
  emailedAt: string | null
  /** What this store holds for them; two stores can hold different ones. */
  phone: string
  email: string
  /** The store's check link, "" until it has one. */
  link: string
}

export type CrewPerson = {
  id: string
  firstName: string
  lastName: string
  email: string
  /** +1XXXXXXXXXX, or "". */
  phone: string
  fromHarri: boolean
  isNew: boolean
  /** One for each store they work at. */
  spots: CrewSpot[]
  /** "Last night", "Nov 28", or null for never. */
  last: string | null
  /** No check in the last year, but they have been here longer than that. */
  longAgo: boolean
  /** Business days in the last 14 they worked on. */
  mornings: string[]
  nights: string[]
}

export type HarriState = { storeId: string; linked: boolean; checkedMinAgo: number | null }

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]

/** The check someone last worked on, the way a person says it. */
export function lastCheckWords(day: string, kind: string, today: string): string {
  const part = kind === "EVENING" ? "night" : kind === "MORNING" ? "morning" : ""
  if (day === today) return part === "night" ? "Tonight" : part ? "This morning" : "Today"
  if (day === addDays(today, -1)) return part === "night" ? "Last night" : part ? "Yesterday morning" : "Yesterday"
  if (day > addDays(today, -7)) return `${DAY_NAMES[weekdayOf(day)]}${part ? ` ${part}` : ""}`
  return shortDay(day)
}

/** The same words inside a sentence: "last night", but "Tuesday night". */
export const midSentence = (words: string): string => (/^(Last|Yesterday|This|Tonight|Today)/.test(words) ? words[0].toLowerCase() + words.slice(1) : words)

export const agoWords = (min: number): string => {
  const n = min < 60 ? min : min < 48 * 60 ? Math.round(min / 60) : Math.round(min / 1440)
  const unit = min < 60 ? "minute" : min < 48 * 60 ? "hour" : "day"
  return `${n} ${unit}${n === 1 ? "" : "s"} ago`
}

export const listWords = (names: string[]): string =>
  names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`

export const fullName = (p: { firstName: string; lastName: string }): string => `${p.firstName} ${p.lastName}`.trim()
export const isOn = (p: CrewPerson): boolean => p.spots.some((s) => s.active)
/** They can sign in, but there is no way to send them their PIN. */
export const isStuck = (p: CrewPerson): boolean => isOn(p) && !p.phone && !p.email

const rank = (p: CrewPerson) => (!isOn(p) ? 3 : isStuck(p) ? 0 : p.isNew ? 1 : 2)

/** Who the store tab and the search leave, whoever needs something first and whoever is off last. */
export function findPeople(people: CrewPerson[], store: string, search: string): CrewPerson[] {
  const q = search.trim().toLowerCase()
  const digits = q.replace(/\D/g, "")
  return people
    .filter((p) => !store || p.spots.some((s) => s.storeId === store))
    .filter(
      (p) =>
        !q ||
        `${fullName(p)} ${p.email} ${p.spots.map((s) => s.store).join(" ")}`.toLowerCase().includes(q) ||
        (digits.length > 2 && p.phone.includes(digits)),
    )
    .sort((a, b) => rank(a) - rank(b))
}

/** Every PIN in use at a store, apart from one person's own. */
export function pinsAt(people: CrewPerson[], storeId: string, exceptCrewId?: string): Set<string> {
  return new Set(people.flatMap((p) => p.spots).filter((s) => s.storeId === storeId && s.crewId !== exceptCrewId && s.pin).map((s) => s.pin!))
}

/** What is wrong with a typed PIN, or null. The server checks again. */
export function pinProblem(pin: string, taken: Set<string>): string | null {
  if (pin.length < 4) return null
  if (taken.has(pin)) return "Someone else has this PIN. Try another."
  if (isWeakPin(pin)) return "Too easy to guess. Skip repeats like 1111 and runs like 1234."
  return null
}

/** A PIN nobody at the store has. */
export function freePin(taken: Set<string>): string {
  const n = new Uint16Array(1)
  for (let i = 0; i < 2000; i++) {
    crypto.getRandomValues(n)
    // Above this the last few numbers would come up more often.
    if (n[0] >= 60_000) continue
    const pin = String(n[0] % 10_000).padStart(4, "0")
    if (!taken.has(pin) && !isWeakPin(pin)) return pin
  }
  return ""
}

/** A change shown before it is saved. `crewIds` says whose places it touches. */
export type CrewPatch = { crewIds: string[]; spot?: Partial<CrewSpot>; person?: Partial<Pick<CrewPerson, "firstName" | "lastName" | "email" | "phone">> }

export function patchPeople(people: CrewPerson[], patch: CrewPatch): CrewPerson[] {
  return people.map((p) => {
    if (!p.spots.some((s) => patch.crewIds.includes(s.crewId))) return p
    return { ...p, ...patch.person, spots: patch.spot ? p.spots.map((s) => (patch.crewIds.includes(s.crewId) ? { ...s, ...patch.spot } : s)) : p.spots }
  })
}
