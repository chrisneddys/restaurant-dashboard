"use client"

import { useState } from "react"
import { useAct } from "@/components/counter/ui"
import { recordDecision } from "@/lib/counter/actions/decision"
import type { PlanCallRef } from "@/lib/counter/week-plan"

/**
 * Done and Skip on one idea, for the plan and the queue. Done freezes the
 * forecast beside the row, so what happened next has something to be held
 * against; Skip only records. No router.refresh(): the action revalidates both
 * pages, and its response carries them without the answered idea.
 */
export function useDecide(ref: PlanCallRef) {
  const { act, stateOf, busy } = useAct()
  const [failed, setFailed] = useState(false)
  const record = (outcome: "commit" | "dismiss") => {
    setFailed(false)
    act(
      outcome,
      () =>
        recordDecision(
          {
            storeId: ref.storeId,
            opportunityType: ref.type,
            opportunityTitle: ref.title,
            opportunityAsOf: ref.asOf,
            predictedImpactUsdPerWeek: ref.impactUsdPerWeek,
            predictedImpactP10: ref.p10,
            predictedImpactP90: ref.p90,
          },
          outcome,
        ),
      { onFailed: () => setFailed(true) },
    )
  }
  return { record, stateOf, busy, failed }
}
