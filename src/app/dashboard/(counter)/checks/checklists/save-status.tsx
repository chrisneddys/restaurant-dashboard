import type { SaveStatus } from "./autosave"

/**
 * The quiet line that stands in for a Save button: "Saving…", "Saved" with
 * a small tick, what is missing, or why it didn't save with Retry. Polite
 * live region, so a screen reader hears it without being interrupted.
 */
export function SaveStatusLine({ status, onRetry, phone }: { status: SaveStatus; onRetry: () => void; phone?: boolean }) {
  let body
  let tone: "bad" | "warn" | undefined
  switch (status.kind) {
    case "idle":
      body = phone ? "Saves by itself" : "Every change saves by itself"
      break
    case "pending":
    case "saving":
      body = "Saving…"
      break
    case "saved":
      body = (
        <>
          {/* Keyed by the save, so the tick pops again on every save. */}
          <svg key={status.n} className="ckl-tick" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden>
            <path d="M3 8.5l3.2 3L13 4.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          {phone ? "Saved" : "Saved · every change saves by itself"}
        </>
      )
      break
    case "invalid":
      tone = "warn"
      body = status.error
      break
    case "error":
      tone = "bad"
      body = (
        <>
          <span>Not saved: {status.error}</span>
          <button type="button" className="ck-link" onClick={onRetry}>
            Retry
          </button>
        </>
      )
      break
  }
  return (
    <span className="ckl-status" data-tone={tone} role="status" aria-live="polite">
      {body}
    </span>
  )
}
