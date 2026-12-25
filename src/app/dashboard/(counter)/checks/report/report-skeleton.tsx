import "@/styles/counter-checks-report.css"

/** The report's outline while it loads: the number and sentence, the two rows of tabs, the list and the panel beside it. */
export function ReportSkeleton() {
  const line = (width: string, height = 11) => <span className="skb skb-line" style={{ width, height }} />
  return (
    <div className="ckr ckr-skel" role="status" aria-busy="true">
      <span className="sr-only">Loading</span>
      <div className="ckr-top">
        <span className="ckr-pct">{line("100px", 40)}</span>
        <div className="ckr-say">
          {line("90%")}
          {line("60%")}
        </div>
        <div className="ckr-range">{line("240px", 38)}</div>
      </div>
      <div className="ckr-bar">
        {line("250px", 38)}
        {line("300px", 38)}
      </div>
      <div className="ckk-split">
        <div className="ckk-split__list">
          {[62, 48, 70, 55, 40, 58].map((w) => (
            <div key={w} className="ckk-row">
              <span className="ckk-row__x">
                {line(`${w}%`)}
                {line("34%")}
                {line("100%", 6)}
              </span>
            </div>
          ))}
        </div>
        <div className="ckk-split__pane" />
      </div>
    </div>
  )
}
