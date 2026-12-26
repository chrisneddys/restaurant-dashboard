import { prisma } from "@/lib/prisma"
import { shortStoreName } from "@/lib/checks/names"
import type { InventoryBoard } from "@/lib/counter/inventory-board"
import type { OtherInventory } from "@/lib/counter/inventory-history"
import type { SectionData } from "@/lib/counter/section-data"
import { weekdayDay } from "@/lib/counter/when"
import { loadInventoryBoard } from "./inventory-board"
import { classify, guardSection, type StreamedSections } from "./types"

/**
 * Inventory, History. The board is This week's own (`loadInventoryBoard`: one
 * flow read for every store, saved); beside it one light query for the
 * inventories the board has no cell for, so each stays reachable. Both by the
 * account.
 */

export type InventoryHistory = { board: InventoryBoard; others: OtherInventory[] }
export type InventoryHistorySections = { history: SectionData<InventoryHistory> }

const STATE: Record<string, OtherInventory["state"]> = { COMPLETED: "Finished", IN_PROGRESS: "Not finished", ABANDONED: "Never finished" }

/** Every inventory of the account, newest first, by name only: no lines, no figures. */
function loadEvery(accountId: string) {
  return prisma.stockCount.findMany({
    where: { store: { accountId } },
    orderBy: { countedAt: "desc" },
    select: { id: true, status: true, countedAt: true, store: { select: { name: true } }, _count: { select: { lines: true } } },
  })
}

/** The inventories with no cell on the board: older than its weeks, never finished, or one of two in a week. */
export function othersOf(board: InventoryBoard, every: Awaited<ReturnType<typeof loadEvery>>): OtherInventory[] {
  const shown = new Set(board.weeks.flatMap((w) => Object.values(w.cells).map((c) => (c.kind === "none" ? null : c.countId))))
  return every
    .filter((c) => !shown.has(c.id))
    .map((c) => ({ id: c.id, store: shortStoreName(c.store.name), day: weekdayDay(c.countedAt), state: STATE[c.status] ?? "Not finished", items: c._count.lines }))
}

export function getInventoryHistorySectionPromises({ accountId }: { accountId: string }): StreamedSections<InventoryHistorySections> {
  return {
    history: guardSection(
      classify(
        async () => {
          const [board, every] = await Promise.all([loadInventoryBoard(accountId), loadEvery(accountId)])
          return board && { board, others: othersOf(board, every) }
        },
        { retryAction: "inventory.history", isEmpty: (d) => d === null, emptyReason: "no_stores" },
      ),
      "inventory.history",
    ) as Promise<SectionData<InventoryHistory>>,
  }
}
