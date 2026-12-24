import "@/styles/counter-checks-crew.css"
import "@/styles/counter-checks-kit.css"

/** The page's own outline while the list loads: the sentence, the bar, eight rows, and the person beside them. */
export function CrewSkeleton() {
  return (
    <div className="cwc cwc-skel" role="status" aria-busy="true">
      <span className="sr-only">Loading</span>
      <div className="cwc-top">
        <span className="skb cwc-skel__say" />
        <span className="skb cwc-skel__find" />
      </div>
      <span className="skb cwc-skel__bar" />
      <div className="ckk-split ckk-split--narrow">
        <div className="ckk-split__list">
          {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
            <span key={i} className="skb cwc-skel__row" />
          ))}
        </div>
        <div className="ckk-split__pane cwc-skel__pane">
          <span className="skb" />
          <span className="skb" />
        </div>
      </div>
    </div>
  )
}
