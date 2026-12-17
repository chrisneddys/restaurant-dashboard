"use client"

/**
 * The per-week actions slot on Past weeks. Empty for now: the "Move to
 * another week" button (the wireframe's, for an inventory filed to the wrong
 * week) is built by a separate change and goes where the marker is.
 */
export function PastWeekActions({ countId, storeId }: { countId: string; storeId: string }) {
  return (
    <span className="ip-past__actions" data-count={countId} data-store={storeId}>
      {/* MOVE_COUNT_SLOT countId */}
    </span>
  )
}
