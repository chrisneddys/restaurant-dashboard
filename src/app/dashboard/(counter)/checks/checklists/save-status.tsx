import { Icon } from "../kit"
import type { SaveStatus } from "./autosave"

/**
 * The quiet word that stands in for a Save button: "Saving", then "Saved"
 * with a tick. Nothing until the first change. Polite live region, so a
 * screen reader hears it without being interrupted. What stops a save is said
 * in full by `SaveProblem`, under the tabs.
 */
export function SaveStatusLine({ status }: { status: SaveStatus }) {
  const saving = status.kind === "pending" || status.kind === "saving"
  const stuck = status.kind === "invalid" || status.kind === "error"
  return (
    <span className="cle-save" data-tone={stuck ? "bad" : undefined} role="status" aria-live="polite">
      {saving && (
        <>
          <i className="cle-save__dot" aria-hidden />
          Saving
        </>
      )}
      {status.kind === "saved" && (
        // Keyed by the save, so the tick pops again on every save.
        <span key={status.n} className="cle-save__ok">
          <Icon name="ok" size={16} />
          Saved
        </span>
      )}
      {stuck && "Not saved yet"}
    </span>
  )
}

export function SaveProblem({ status, onRetry }: { status: SaveStatus; onRetry: () => void }) {
  if (status.kind !== "invalid" && status.kind !== "error") return null
  return (
    <div className="cle-stuck ckk-in" role="alert">
      <span>{status.error}</span>
      {status.kind === "error" && (
        <button type="button" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  )
}
