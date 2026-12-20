/**
 * The phone Ask's loading boundary — the flicker before the page paints (it
 * awaits a session and a store list, nothing else). Drawn in the new screens'
 * own shapes, like the desk's: the head's height and an answer's first lines.
 * The answer's own wait is the thinking screen on the page itself.
 */
export default function MobileAskLoading() {
  return (
    <div className="ath ath--phone" aria-busy="true" aria-label="Loading Ask">
      <div className="ath-head" />
      <div className="ath-hold" aria-hidden="true">
        <i className="n" />
        <i />
        <i />
      </div>
    </div>
  )
}
