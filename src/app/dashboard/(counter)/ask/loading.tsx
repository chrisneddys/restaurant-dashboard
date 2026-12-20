/**
 * Ask's loading boundary — the flicker between pressing Ask and the page
 * painting (the page awaits a session and a store list, nothing else).
 *
 * Drawn in the new screens' own shapes (`.ath-*`, see
 * `src/components/counter/ask/thread.tsx`'s `ThreadHold`): the head's height
 * and the first lines of an answer, so the page arriving replaces them in
 * place rather than pushing a different skeleton out of the way. The
 * answer's own wait is the thinking screen on the page itself.
 */
export default function AskLoading() {
  return (
    <div className="ath" aria-busy="true" aria-label="Loading Ask">
      <div className="ath-head" />
      <div className="ath-hold" aria-hidden="true">
        <i className="n" />
        <i />
        <i />
      </div>
    </div>
  )
}
