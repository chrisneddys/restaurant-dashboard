import { IntentLink as Link } from "@/components/counter/shell/intent-link"
import type { WalkData } from "@/lib/counter/adapters/count"

/**
 * The first screen of the inventory: which store. Picking one opens the walk
 * itself (`OwnerCount`). `base` is the Inventory section this sits in, so its
 * links stay on the same surface.
 */
export function StorePick({ cards, base }: { cards: WalkData["storeCards"]; base: "/dashboard/count" | "/m/count" }) {
  return (
    <div className="cw">
      <div className="cw__top">
        <h2 className="cw__h">Which store&rsquo;s inventory?</h2>
        <p className="cw__sub">Pick the store you&apos;re standing in. It opens on the first item to enter.</p>
      </div>
      <div className="cw-pick">
        {cards.map((c) => (
          <Link key={c.id} className="cw-pick__store" href={`${base}/walk?${new URLSearchParams({ store: c.id }).toString()}`}>
            <b>{c.name}</b>
            <span className={c.inProgress != null ? "cw-pick__open" : undefined}>
              {c.inProgress != null
                ? `Not finished, ${c.inProgress} entered. Pick up where you left off`
                : c.lastFinished
                  ? `Last finished ${c.lastFinished}`
                  : "No inventory yet"}
            </span>
            <i aria-hidden="true">›</i>
          </Link>
        ))}
      </div>
    </div>
  )
}
