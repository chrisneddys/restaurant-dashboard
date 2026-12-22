import { IntentLink as Link } from "@/components/counter/shell/intent-link"
import type { ReactNode } from "react"

/**
 * The home list: a section's first screen as a short list in place of tabs
 * (DESIGN.md "Page layout", "Home list"; owner-approved for Inventory on
 * 2026-12-07). At most five lines. Each line carries its own answer, so the
 * list is the summary, and each opens one screen that obeys the page layout
 * rules on its own. `npm run tokens` fails a list with more than five lines.
 */
export function HomeList({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="cu-home" role="list" aria-label={label}>
      {children}
    </div>
  )
}

/** How far a figure can be trusted, said in words beside it. */
export function SureTag({ sure }: { sure: "rough" | "cant" }) {
  return (
    <span className={`cu-sure cu-sure--${sure}`}>
      <i aria-hidden="true">
        <b style={{ height: 5 }} data-on={sure === "rough" ? "" : undefined} />
        <b style={{ height: 8 }} />
        <b style={{ height: 11 }} />
      </i>
      {sure === "rough" ? "Rough figure" : "Can't tell yet"}
    </span>
  )
}

/**
 * One line of a home list. The whole line opens `href`; `action` is the one
 * button a line may carry beside it (Inventory's "Log waste"). With `loading`
 * the answer and the line under it are grey bars of the same size, so the
 * list does not move when the figure lands.
 */
export function HomeLine({
  label,
  href,
  answer,
  sub,
  sure,
  action,
  loading = false,
}: {
  label: string
  href: string
  answer?: ReactNode
  sub?: ReactNode
  sure?: "sure" | "rough" | "cant"
  action?: ReactNode
  loading?: boolean
}) {
  return (
    <div className="cu-home__line" role="listitem">
      <Link className="cu-home__go" href={href}>
        <span className="cu-home__label">
          {label}
          {!loading && sure && sure !== "sure" ? <SureTag sure={sure} /> : null}
        </span>
        {loading ? (
          <>
            <span className="sr-only">Loading</span>
            <span className="cu-home__sk cu-home__sk--a" />
            <span className="cu-home__sk cu-home__sk--s" />
          </>
        ) : (
          <>
            <span className="cu-home__answer">{answer}</span>
            <span className="cu-home__sub">{sub}</span>
          </>
        )}
      </Link>
      {action ? <span className="cu-home__act">{action}</span> : (
        <svg className="cu-home__chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M9 6l6 6-6 6" />
        </svg>
      )}
    </div>
  )
}
