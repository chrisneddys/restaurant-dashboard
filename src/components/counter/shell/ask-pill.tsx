import { CneMark } from "../brand/cne-mark"

/**
 * The ask bar at the foot of every desk page: the phone's floating pill, at
 * rest. Pressing it (or ⌘K) opens the Ask panel, which grows up out of the
 * same spot. The Ask page has its own composer there, so it draws none.
 */
export function AskPill() {
  return (
    <button className="askpill" type="button" data-askabout="" aria-label="Ask CNE AI">
      <span className="askpill__key" aria-hidden="true">
        <CneMark height={22} />
      </span>
      <span className="askpill__ph">Ask anything</span>
      <kbd>⌘K</kbd>
    </button>
  )
}
