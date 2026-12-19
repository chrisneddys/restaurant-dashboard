/**
 * Fixtures written as `countedByCrewMember: { firstName }` / `countedByUser:
 * { name }` read back the way the loaders now ask: the stock count carries two
 * ids, and one crew read and one user read name them. `idForm` turns a fixture
 * row into the id form and records the names; `crewRows` and `userRows` are
 * what those two reads answer.
 */
type CrewName = { firstName: string | null; lastName: string | null }
type UserName = { name: string | null }

export function countedByFixtures() {
  const crew = new Map<string, CrewName>()
  const users = new Map<string, UserName>()
  const idFor = <T extends object>(map: Map<string, T>, prefix: string, v: T | null | undefined) => {
    if (!v) return null
    const id = `${prefix}:${JSON.stringify(v)}`
    map.set(id, v)
    return id
  }
  return {
    idForm<R extends Record<string, unknown>>(rows: R[]) {
      return rows.map((r) => {
        const { countedByCrewMember, countedByUser, ...rest } = r as R & { countedByCrewMember?: CrewName | null; countedByUser?: UserName | null }
        return {
          ...rest,
          countedByCrewMemberId: idFor(crew, "crew", countedByCrewMember),
          countedByUserId: idFor(users, "user", countedByUser) ?? "user:none",
        }
      })
    },
    crewRows: () => [...crew].map(([id, v]) => ({ id, ...v })),
    userRows: () => [...users].map(([id, v]) => ({ id, ...v })),
  }
}
