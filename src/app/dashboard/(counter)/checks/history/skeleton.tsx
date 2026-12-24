import "@/styles/counter-checks-history.css"

/** History's own outline: the sentence, the tab bars, the month and the open check, each the size of what replaces it. */
export function HistorySkeleton() {
  return (
    <div className="ckh" role="status">
      <span className="sr-only">Loading</span>
      <div className="ckh-top">
        <span className="ckh-sk ckh-sk--say" />
        <span className="ckh-sk ckh-sk--find" />
      </div>
      <div className="ckh-bar">
        <span className="ckh-sk ckh-sk--tabs" />
        <span className="ckh-sk ckh-sk--tabs" />
      </div>
      <div className="ckk-split ckh-sk-split">
        <div className="ckh-grid" aria-hidden>
          {Array.from({ length: 42 }, (_, i) => (
            <span key={i} className="ckh-sk ckh-sk--day" />
          ))}
        </div>
        <div className="ckk-split__pane ckh-sk-pane" aria-hidden>
          <PanelSkeleton />
        </div>
      </div>
    </div>
  )
}

/** Rows holding the place of one check while it is read. */
export function PanelSkeleton() {
  return (
    <div className="ckh-sk-rows" aria-busy="true">
      <span className="sr-only">Loading this check</span>
      {[62, 48, 70, 54, 66, 44].map((w) => (
        <span key={w}>
          <i className="ckh-sk" />
          <i className="ckh-sk" style={{ width: `${w}%` }} />
        </span>
      ))}
    </div>
  )
}
