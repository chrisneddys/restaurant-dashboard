"use client"

import { MoveCountButton } from "@/components/counter/move-count-button"

/**
 * What an owner can do to a finished inventory: "Move to another week", for
 * one filed to the wrong week. The action is owner only and checks the target
 * week again under the store's lock. `onMoved` is told after a move lands,
 * besides the page's own refresh. `weekLabel` is the Sunday the week it is
 * filed in ends ("Sun, Dec 13").
 */
export function PastWeekActions({ countId, storeId, weekLabel, onMoved }: { countId: string; storeId: string; weekLabel: string; onMoved?: () => void }) {
  return (
    <span className="inv-move" data-count={countId} data-store={storeId}>
      <MoveCountButton countId={countId} storeId={storeId} weekLabel={weekLabel} onMoved={onMoved} />
    </span>
  )
}
