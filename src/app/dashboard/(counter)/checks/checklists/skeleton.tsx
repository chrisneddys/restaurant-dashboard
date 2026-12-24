import "@/styles/counter-checks-kit.css"
import "@/styles/counter-checklists.css"

/** The page's own outline while the lists load: the sentence, each store's two rows, and the picked list beside them. No hooks: `loading.tsx` draws it too. */
export function EditorSkeleton({ phone = false }: { phone?: boolean }) {
  const rows = (
    <div className="cle-lists">
      {[0, 1, 2].map((s) => (
        <div key={s}>
          <span className="skb cle-skel__h" />
          <span className="skb cle-skel__r" />
          <span className="skb cle-skel__r" />
        </div>
      ))}
    </div>
  )
  return (
    <div className="cle cle-skel" role="status" aria-busy="true">
      <span className="sr-only">Loading</span>
      <span className="skb cle-skel__say" />
      {phone ? (
        rows
      ) : (
        <div className="ckk-split ckk-split--narrow">
          <div className="ckk-split__list">{rows}</div>
          <div className="ckk-split__pane cle-skel__pane">
            <span className="skb cle-skel__r" />
            <span className="skb cle-skel__tabs" />
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <span key={i} className="skb cle-skel__t" />
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
