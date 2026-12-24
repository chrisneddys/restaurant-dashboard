// Server-only, not a server action: nothing in the browser calls these, so
// they are plain functions and cannot be invoked from outside the server.
// Browser saves go through `src/lib/counter/actions/`.
import "server-only"
import { getSession } from "@/lib/auth-scope"
import { revalidatePath } from "next/cache"
import { hasOwnerAccess } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import { Prisma } from "@/generated/prisma/client"
import { ymdUTC as ymd } from "@/lib/date-utils"
import { forecastRevenueOf } from "@/lib/forecasts/reconciliation-prefs"
import type { OpportunityType } from "@/types/growth"
import type { FrozenDay } from "@/lib/decisions/decision-outcome"

/**
 * Recording what the owner decided, and freezing the counterfactual.
 *
 * "Mark done" lived in React state, so it forgot on refresh and nothing could
 * ever learn whether a recommendation had been worth making. Committing now
 * writes a row and, with it, the forecast for the days ahead exactly as it
 * stood *before* the decision — which is what makes "did it work?" answerable
 * later without an experiment.
 */

/** Days of forecast frozen at commit time. Long enough to judge a week. */
const FREEZE_HORIZON_DAYS = 14

type DecisionActionResult =
  | { ok: true }
  | { ok: false; error: "unauthorized" | "store_not_in_account" | "not_found" }

interface DecisionRef {
  storeId: string
  opportunityType: OpportunityType
  opportunityTitle: string
  opportunityAsOf: string
  predictedImpactUsdPerWeek: number
  predictedImpactP10?: number | null
  predictedImpactP90?: number | null
}

async function authorize(storeId: string) {
  const session = await getSession()
  if (!session?.user || !hasOwnerAccess(session.user.role)) {
    return { ok: false as const, error: "unauthorized" as const }
  }
  const store = await prisma.store.findUnique({
    where: { id: storeId },
    select: { id: true, accountId: true },
  })
  if (!store) return { ok: false as const, error: "not_found" as const }
  if (store.accountId !== session.user.accountId) {
    return { ok: false as const, error: "store_not_in_account" as const }
  }
  return { ok: true as const, userId: session.user.id }
}

/**
 * The forecast as it stands right now, before the decision takes effect.
 *
 * Reads the newest generation only. Every row in it was generated before this
 * call, which is the whole basis of the comparison — a forecast written after
 * the fact would already contain the decision's effect and prove nothing.
 */
async function freezeForecast(storeId: string): Promise<FrozenDay[]> {
  const today = new Date()
  today.setUTCHours(0, 0, 0, 0)
  const until = new Date(today)
  until.setUTCDate(until.getUTCDate() + FREEZE_HORIZON_DAYS)

  const rows = await prisma.forecastDailyRevenue.findMany({
    where: {
      storeId,
      hourBucket: 0,
      forecastDate: { gte: today, lte: until },
    },
    orderBy: { generatedAt: "desc" },
    take: FREEZE_HORIZON_DAYS * 4,
    select: {
      forecastDate: true,
      predictedRevenue: true,
      p10: true,
      p90: true,
      reconciledRevenue: true,
      reconciledP10: true,
      reconciledP90: true,
      reconciledAt: true,
      generatedAt: true,
    },
  })

  const seen = new Set<string>()
  const out: FrozenDay[] = []
  for (const r of rows) {
    const date = ymd(r.forecastDate)
    if (seen.has(date)) continue
    seen.add(date)
    // What the page showed when the owner decided, so the later comparison is
    // against the figure they read.
    const figure = forecastRevenueOf(r)
    out.push({
      date,
      predicted: figure.revenue,
      p10: figure.p10,
      p90: figure.p90,
    })
  }
  return out.sort((a, b) => a.date.localeCompare(b.date))
}

/**
 * The owner is taking this action. Freezes the counterfactual alongside it.
 *
 * Upsert rather than insert: re-deciding the same opportunity replaces the
 * previous call, and re-freezes, because the relevant counterfactual is the one
 * from the moment the owner actually committed.
 */
export async function commitDecision(input: DecisionRef): Promise<DecisionActionResult> {
  const auth = await authorize(input.storeId)
  if (!auth.ok) return auth

  const frozen = await freezeForecast(input.storeId)
  const key = {
    storeId_opportunityType_opportunityTitle: {
      storeId: input.storeId,
      opportunityType: input.opportunityType,
      opportunityTitle: input.opportunityTitle,
    },
  }
  const shared = {
    opportunityAsOf: new Date(`${input.opportunityAsOf}T00:00:00Z`),
    state: "COMMITTED" as const,
    dismissReason: null,
    decidedByUserId: auth.userId,
    decidedAt: new Date(),
    predictedImpactUsdPerWeek: input.predictedImpactUsdPerWeek,
    predictedImpactP10: input.predictedImpactP10 ?? null,
    predictedImpactP90: input.predictedImpactP90 ?? null,
    // Prisma's JSON input type has no structural overlap with a typed array,
    // so the shape is asserted here and re-validated on read.
    frozenForecast:
      frozen.length > 0 ? (frozen as unknown as Prisma.InputJsonValue) : undefined,
  }

  await prisma.decisionLog.upsert({
    where: key,
    create: {
      storeId: input.storeId,
      opportunityType: input.opportunityType,
      opportunityTitle: input.opportunityTitle,
      ...shared,
    },
    update: shared,
  })

  revalidatePath("/dashboard/decisions")
  return { ok: true }
}

/**
 * The owner is passing on this one. A reason is optional but wanted: an owner
 * who skips every menu-engineering card for two months is telling the ranker
 * something no accuracy metric captures.
 *
 * No forecast is frozen — there is no effect to measure.
 */
export async function dismissDecision(
  input: DecisionRef & { reason?: string },
): Promise<DecisionActionResult> {
  const auth = await authorize(input.storeId)
  if (!auth.ok) return auth

  const shared = {
    opportunityAsOf: new Date(`${input.opportunityAsOf}T00:00:00Z`),
    state: "DISMISSED" as const,
    dismissReason: input.reason?.trim() || null,
    decidedByUserId: auth.userId,
    decidedAt: new Date(),
    predictedImpactUsdPerWeek: input.predictedImpactUsdPerWeek,
    predictedImpactP10: input.predictedImpactP10 ?? null,
    predictedImpactP90: input.predictedImpactP90 ?? null,
  }

  await prisma.decisionLog.upsert({
    where: {
      storeId_opportunityType_opportunityTitle: {
        storeId: input.storeId,
        opportunityType: input.opportunityType,
        opportunityTitle: input.opportunityTitle,
      },
    },
    create: {
      storeId: input.storeId,
      opportunityType: input.opportunityType,
      opportunityTitle: input.opportunityTitle,
      ...shared,
    },
    update: shared,
  })

  revalidatePath("/dashboard/decisions")
  return { ok: true }
}

