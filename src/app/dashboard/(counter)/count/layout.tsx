import "@/styles/counter-inv.css"
import { StoreBarStores } from "@/components/counter"
import { getOverviewStores } from "@/lib/counter/adapters/overview"

/**
 * Inventory's store bar reads its store list from here: the shell's own
 * `getOverviewStores()` (cached per request, so this is the same read the
 * shell makes, not a second one), handed down as a promise so the bar is on
 * screen with the first paint of every screen in the section and of its
 * loading state, before any figure.
 */
export default function InventoryLayout({ children }: { children: React.ReactNode }) {
  return <StoreBarStores stores={getOverviewStores()}>{children}</StoreBarStores>
}
