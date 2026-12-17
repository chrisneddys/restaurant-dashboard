"use client"

import { MoveCountButton } from "@/components/counter/move-count-button"

/**
 * The per-week actions on Past weeks: "Move to another week", for an
 * inventory filed to the wrong week. The action is owner only and checks the
 * target week again under the store's lock.
 */
export function PastWeekActions({ countId, storeId, weekLabel }: { countId: string; storeId: string; weekLabel: string }) {
  return (
    <span className="ip-past__actions" data-count={countId} data-store={storeId}>
      <MoveCountButton countId={countId} storeId={storeId} weekLabel={weekLabel} />
    </span>
  )
}
