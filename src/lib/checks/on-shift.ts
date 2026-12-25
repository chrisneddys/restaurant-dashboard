import { addDays, dayToDb, dbToDay, dueAtFor, opensAtFor, type CheckWindow } from "./time"
import { fullName } from "@/lib/counter/write-ups"
import { prisma } from "@/lib/prisma"

/** A posted shift. Harri's clock times come as if they were UTC. */
export type ShiftRow = { storeId: string; day: string; name: string; start: Date; end: Date }

/** Everyone on the posted schedule over these days, by name. Names come from the crew list, else Harri's own roster. */
export async function loadShifts(accountId: string, fromDay: string, toDay: string): Promise<ShiftRow[]> {
  const store = { accountId }
  const [shifts, crew, roster] = await Promise.all([
    prisma.harriShift.findMany({
      where: { store, isVirtual: false, userId: { not: null }, date: { gte: dayToDb(fromDay), lte: dayToDb(toDay) } },
      select: { storeId: true, date: true, userId: true, startTime: true, endTime: true },
      orderBy: { startTime: "asc" },
    }),
    prisma.crewMember.findMany({ where: { store, harriUserId: { not: null } }, select: { harriUserId: true, firstName: true, lastName: true } }),
    prisma.harriEmployee.findMany({ where: { store }, select: { userId: true, firstName: true, lastName: true } }),
  ])
  const names = new Map<number, string>()
  for (const e of roster) names.set(e.userId, fullName(e.firstName, e.lastName))
  for (const c of crew) names.set(c.harriUserId!, fullName(c.firstName, c.lastName))
  return shifts.flatMap((s) => {
    const name = names.get(s.userId!)
    return name ? [{ storeId: s.storeId, day: dbToDay(s.date), name, start: s.startTime, end: s.endTime }] : []
  })
}

/** Who was scheduled while a check was open, from when crew could see it to when it was due. */
export function onShiftFor(shifts: readonly ShiftRow[], storeId: string, day: string, w: CheckWindow): string[] {
  const midnight = dayToDb(day).getTime()
  const opens = midnight + opensAtFor(day, w) * 60_000
  const due = midnight + dueAtFor(day, w) * 60_000
  // A night check runs past midnight, so the next day's early shift can overlap it too.
  const days = [day, addDays(day, 1)]
  return [...new Set(shifts.filter((s) => s.storeId === storeId && days.includes(s.day) && s.start.getTime() < due && s.end.getTime() > opens).map((s) => s.name))]
}
