"use client"

import type { PlainStore } from "@/lib/counter/adapters/inventory-plain"
import type { BoardWeek } from "@/lib/counter/inventory-board"
import { INVENTORY_WALK_HREF } from "@/lib/counter/nav"
import { useInv } from "../inventory-ui"
import { Acts, BtnLink, Middle } from "./bits"
import { CrewLinkBtn } from "./crew-link"

/** A store with no inventory for a week that can no longer be sent in. */
export function NotCounted({ store, week }: { store: PlainStore & { crewLink?: string | null }; week: BoardWeek }) {
  const to = useInv()
  return (
    <Middle icon="list" tone="warn">
      <p><b>{store.name} was not counted for the week ending {week.end}.</b><br />Nothing can be added up for it. The next inventory covers both weeks.</p>
      <Acts middle>
        <CrewLinkBtn go store={store} />
        <BtnLink href={to(INVENTORY_WALK_HREF, { store: store.id })}>Count it myself</BtnLink>
      </Acts>
      {week.current ? null : <p className="mut"><small>One started now is not for that week any more.</small></p>}
    </Middle>
  )
}
