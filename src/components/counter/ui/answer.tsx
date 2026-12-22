import type { ReactNode } from "react"
import { MoreText } from "./more-text"

/**
 * The one plain sentence a "Made Plain" page opens with.
 *
 * Shared block: replaces `.say`'s sentence, `.lede`, `.pl-lead`, `.iv-lede`,
 * `.iv-say`, `.ck-plain`, `.pp-say` and `.rs-lead`. Wrap the figures that
 * matter in `<b>`; nothing else is styled.
 *
 * On a phone a long answer pushed the figures off the screen (owner,
 * 2026-12-21), so there it opens with its first sentence or two and "More"
 * shows the rest in place. Both parts are in the server's HTML and the phone's
 * stylesheet does the hiding, so nothing moves when the page comes to life,
 * and the desk always shows the whole answer.
 */
export function Answer({ children }: { children: ReactNode }) {
  return (
    <p className="cu-answer">
      <MoreText noun="summary">{children}</MoreText>
    </p>
  )
}
