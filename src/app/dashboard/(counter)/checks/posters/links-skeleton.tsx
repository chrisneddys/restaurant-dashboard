import "@/styles/counter-checks-links.css"
import "@/styles/counter-checks-kit.css"

/** The page's own outline while it loads: the sentence, five rows, and the poster beside them. */
export function LinksSkeleton() {
  return (
    <div className="ckl ckl-skel" role="status" aria-busy="true">
      <span className="sr-only">Loading</span>
      <div className="ckl-top">
        <span className="skb ckl-skel__say" />
        <span className="skb ckl-skel__btn" />
      </div>
      <div className="ckk-split ckk-split--narrow">
        <div className="ckk-split__list">
          {[0, 1, 2, 3, 4].map((i) => (
            <span key={i} className="skb ckl-skel__row" />
          ))}
        </div>
        <div className="ckk-split__pane ckl-skel__pane">
          <span className="skb" />
        </div>
      </div>
    </div>
  )
}
