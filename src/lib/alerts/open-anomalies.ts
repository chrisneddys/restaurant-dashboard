/**
 * The odd days and items still open, one row per thing that happened.
 *
 * The nightly detector writes `AnomalyEvent`; Needs you is `Alert`, built from
 * it. The owner closes the alert, and nothing used to tell the event, so Week
 * ahead and Ask kept saying it was open. And one odd day can be stored several
 * times (the detector used to write it again each night). So every reader of
 * open events comes through here: repeats become one, and an event whose alert
 * was closed is left out. Read at the moment of asking, so Undo on Needs you
 * brings it back everywhere too.
 */

type Db = Pick<typeof import("@/lib/prisma").prisma, "anomalyEvent" | "alert">

/** More stored copies than any window holds today (a month is under 60). */
const READ_MAX = 1000

const keyOf = (e: { storeId: string; target: string; targetId: string | null; occurredOn: Date }) =>
  `${e.storeId}|${e.target}|${e.targetId ?? "-"}|${e.occurredOn.toISOString().slice(0, 10)}`

export async function readOpenAnomalies(db: Db, scope: { storeIds: string[]; since: Date }) {
  const { storeIds, since } = scope
  const [events, closed] = await Promise.all([
    db.anomalyEvent.findMany({
      where: { storeId: { in: storeIds }, status: "OPEN", occurredOn: { gte: since } },
      orderBy: [{ occurredOn: "desc" }, { detectedAt: "desc" }],
      take: READ_MAX,
      select: {
        id: true,
        storeId: true,
        target: true,
        targetId: true,
        occurredOn: true,
        residual: true,
        zScore: true,
        method: true,
        status: true,
        detectedAt: true,
      },
    }),
    db.alert.findMany({
      where: {
        storeId: { in: storeIds },
        source: "ANOMALY_EVENT",
        status: { not: "OPEN" },
        occurredOn: { gte: since },
      },
      select: { storeId: true, target: true, targetId: true, occurredOn: true },
    }),
  ])
  const done = new Set(closed.map(keyOf))
  return events.filter((e) => {
    const key = keyOf(e)
    if (done.has(key)) return false
    // The newest copy leads (the read's own order); the rest are repeats.
    done.add(key)
    return true
  })
}
