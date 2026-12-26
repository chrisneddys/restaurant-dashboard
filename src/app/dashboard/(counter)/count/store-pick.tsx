import type { CSSProperties } from "react"
import { IntentLink as Link } from "@/components/counter/shell/intent-link"
import type { WalkData } from "@/lib/counter/adapters/count"
import { ListHead, StoreBadge } from "./kit/bits"
import { Icon } from "./kit/icons"

/**
 * The first screen of the inventory: which store. Picking one opens the walk
 * itself (`OwnerCount`). `base` is the Inventory section this sits in, so its
 * links stay on the same surface.
 */
export function StorePick({ cards, base }: { cards: WalkData["storeCards"]; base: "/dashboard/count" | "/m/count" }) {
  return (
    <div className="inv inv-pick" data-single="">
      <ListHead aside="Each item saves as you go">Which store are you standing in?</ListHead>
      {cards.map((c, i) => (
        <Link key={c.id} className="inv-r inv-in" style={{ "--d": i } as CSSProperties} href={`${base}/walk?${new URLSearchParams({ store: c.id }).toString()}`}>
          <StoreBadge store={c} />
          <span className="inv-x">
            <b>{c.name}</b>
            <small data-tone={c.inProgress != null ? "warn" : undefined}>
              {c.inProgress != null
                ? `Not finished, ${c.inProgress} entered. Pick up where you left off`
                : c.lastFinished
                  ? `Last finished ${c.lastFinished}`
                  : "No inventory yet"}
            </small>
          </span>
          <Icon name="next" />
        </Link>
      ))}
    </div>
  )
}
