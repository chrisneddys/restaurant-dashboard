// ErrorEvent analytics — recent errors, 24h count, hourly/daily histogram.

import { prisma } from "@/lib/prisma"

export async function getErrorCount24h() {
  const since = new Date(Date.now() - 24 * 3600_000)
  return prisma.errorEvent.count({ where: { occurredAt: { gte: since } } })
}

