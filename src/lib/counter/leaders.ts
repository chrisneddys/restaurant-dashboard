/**
 * Stores › Leaders: who runs each store. The one place that decides the
 * seats, the score criteria, how a person is keyed, and what a score adds up
 * to. The adapter (`adapters/leaders.ts`), the actions (`actions/leaders.ts`)
 * and the page all read these, so a seat or a criterion is added here once.
 *
 * A person is keyed by their lower-cased full name, because the crew list
 * holds one CrewMember row per store: Manuel at three stores is three rows
 * and one person on the board.
 */

export const LEADER_ROLES = [
  { key: "gm", label: "General manager", short: "GM", slots: 1 },
  { key: "agm", label: "Assistant GM", short: "AGM", slots: 1 },
  { key: "am", label: "Morning leader", short: "Morning", slots: 1 },
  { key: "pm", label: "Night leader", short: "Night", slots: 1 },
  { key: "lead", label: "Shift lead", short: "Lead", slots: 3 },
] as const

export type LeaderRoleKey = (typeof LEADER_ROLES)[number]["key"]

export function isLeaderRole(v: string): v is LeaderRoleKey {
  return LEADER_ROLES.some((r) => r.key === v)
}

export function roleOf(key: string) {
  return LEADER_ROLES.find((r) => r.key === key) ?? null
}

/**
 * What a crew member is scored on, 1 (poor) to 5 (great). Drawn from the
 * quick-service review templates owners use (attendance, speed of service,
 * order accuracy, food safety and cleanliness, guest service, teamwork), plus
 * one for running a shift that only leaders get.
 */
export const LEADER_CRITERIA = [
  { key: "show", label: "Shows up", help: "On time, works the full shift, covers when asked" },
  { key: "speed", label: "Speed", help: "Keeps tickets moving at the rush" },
  { key: "acc", label: "Order accuracy", help: "Right food, right bag, nothing missing" },
  { key: "safe", label: "Food safety and clean", help: "Temps, hand washing, clean as you go, closing list" },
  { key: "guest", label: "Guest service", help: "Friendly, fixes a problem without calling a manager" },
  { key: "team", label: "Teamwork and attitude", help: "Helps others, takes coaching, no drama" },
  { key: "lead", label: "Runs a shift", help: "Sets positions, watches labor, handles cash and checks" },
] as const

export type LeaderCriterionKey = (typeof LEADER_CRITERIA)[number]["key"]

export const SCORE_WORDS = ["", "Poor", "Needs work", "OK", "Good", "Great"] as const

export const JOBS = ["Cashier", "Line cook", "Cashier + line cook"] as const

export const MAX_NOTE_CHARS = 1000

export type Scores = Partial<Record<LeaderCriterionKey, number>>

/** "  manuel  KAPOUSHIAN " → "manuel kapoushian". */
export function nameKey(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase()
}

/** "maicol acosta" → "Maicol Acosta"; keeps a name that already has capitals. */
export function displayName(first: string, last: string | null | undefined): string {
  const fix = (w: string) => (w && w === w.toLowerCase() ? w[0].toUpperCase() + w.slice(1) : w)
  return [first, last ?? ""]
    .join(" ")
    .trim()
    .split(/\s+/)
    .map(fix)
    .join(" ")
}

export function initials(name: string): string {
  const w = name.trim().split(/\s+/)
  return ((w[0]?.[0] ?? "") + (w.length > 1 ? w[w.length - 1][0] : "")).toUpperCase()
}

/** Keeps only known criteria with whole scores 1 to 5. */
export function cleanScores(raw: unknown): Scores {
  const out: Scores = {}
  if (!raw || typeof raw !== "object") return out
  for (const c of LEADER_CRITERIA) {
    const v = (raw as Record<string, unknown>)[c.key]
    if (typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 5) out[c.key] = v
  }
  return out
}

/** The plain average of the criteria scored so far, or null when none are. */
export function averageScore(scores: Scores): number | null {
  const v = Object.values(scores).filter((n): n is number => typeof n === "number")
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null
}

export type ScoreTone = "good" | "warn" | "bad" | "none"

export function scoreTone(avg: number | null): ScoreTone {
  if (avg == null) return "none"
  return avg >= 4 ? "good" : avg >= 3 ? "warn" : "bad"
}

/** The seats of one store, in board order: `gm-0`, `agm-0`, … `lead-2`. */
export function seatKeys(): { role: LeaderRoleKey; slot: number }[] {
  return LEADER_ROLES.flatMap((r) => Array.from({ length: r.slots }, (_, slot) => ({ role: r.key, slot })))
}

export type CrewSource = { storeId: string; firstName: string; lastName: string | null; jobs: string[] }
export type PersonRow = {
  nameKey: string
  name: string
  addedByHand: boolean
  isOwner: boolean
  storeIds: string[]
  job: string | null
  scores: unknown
  note: string | null
}

export type BoardPerson = {
  key: string
  name: string
  initials: string
  /** Store ids they work at, in the order given by `storeOrder`. */
  storeIds: string[]
  job: string | null
  isOwner: boolean
  addedByHand: boolean
  scores: Scores
  note: string
}

function jobWord(jobs: Set<string>): string | null {
  const cash = [...jobs].some((j) => /cash/i.test(j))
  const cook = [...jobs].some((j) => /cook|line|grill|kitchen/i.test(j))
  if (cash && cook) return "Cashier + line cook"
  if (cash) return "Cashier"
  if (cook) return "Line cook"
  return null
}

/**
 * Everyone on the board: active crew, merged by name across stores, then the
 * saved rows laid over them (owner flag, scores, notes), then people added by
 * hand who are not in the crew list. Owners first, then by name.
 */
export function buildPeople(crew: CrewSource[], saved: PersonRow[], storeOrder: string[]): BoardPerson[] {
  const byKey = new Map<string, BoardPerson & { jobSet: Set<string> }>()
  for (const c of crew) {
    const name = displayName(c.firstName, c.lastName)
    const key = nameKey(name)
    if (!key) continue
    let p = byKey.get(key)
    if (!p) {
      p = { key, name, initials: initials(name), storeIds: [], job: null, isOwner: false, addedByHand: false, scores: {}, note: "", jobSet: new Set() }
      byKey.set(key, p)
    }
    if (!p.storeIds.includes(c.storeId)) p.storeIds.push(c.storeId)
    c.jobs.forEach((j) => p.jobSet.add(j))
  }
  for (const s of saved) {
    let p = byKey.get(s.nameKey)
    if (!p) {
      p = { key: s.nameKey, name: s.name, initials: initials(s.name), storeIds: [], job: null, isOwner: false, addedByHand: true, scores: {}, note: "", jobSet: new Set() }
      byKey.set(s.nameKey, p)
    }
    p.isOwner = s.isOwner
    p.addedByHand = p.addedByHand && s.addedByHand
    for (const id of s.storeIds) if (!p.storeIds.includes(id)) p.storeIds.push(id)
    if (s.job) p.jobSet.add(s.job)
    p.scores = cleanScores(s.scores)
    p.note = s.note ?? ""
  }
  const rank = (id: string) => {
    const i = storeOrder.indexOf(id)
    return i < 0 ? 99 : i
  }
  return [...byKey.values()]
    .map(({ jobSet, ...p }) => ({ ...p, storeIds: p.storeIds.filter((id) => rank(id) < 99).sort((a, b) => rank(a) - rank(b)), job: jobWord(jobSet) }))
    .sort((a, b) => Number(b.isOwner) - Number(a.isOwner) || a.name.localeCompare(b.name))
}
