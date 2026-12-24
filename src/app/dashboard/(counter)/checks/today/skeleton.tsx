/** The board's shape while its figures load, so nothing jumps when they land. */
export function BoardSkeleton({ phone = false }: { phone?: boolean }) {
  return (
    <div className="cks" data-single={phone || undefined} aria-hidden>
      <div className="cks-top">
        <div>
          <span className="cks-bone" style={{ width: "min(30ch, 80%)", height: 24 }} />
        </div>
        <span className="cks-bone" style={{ width: phone ? "100%" : 390, maxWidth: "100%", height: 62, borderRadius: 16 }} />
      </div>
      <div className="cks-two">
        <div className="cks-list">
          {[0, 1, 2].map((s) => (
            <section key={s}>
              <h3>
                <span className="cks-bone" style={{ width: 90, height: 16 }} />
              </h3>
              {[0, 1].map((r) => (
                <div key={r} className="cks-row">
                  <span className="cks-bone cks-bone--disc" />
                  <span className="cks-bone" style={{ width: "60%", height: 18 }} />
                </div>
              ))}
            </section>
          ))}
        </div>
        {!phone && (
          <div className="cks-card">
            <div className="cks-head">
              <span className="cks-bone cks-bone--disc" />
              <span className="cks-bone" style={{ width: 180, height: 20 }} />
            </div>
            <span className="cks-bone" style={{ height: 52, margin: "0 16px", borderRadius: 26 }} />
          </div>
        )}
      </div>
    </div>
  )
}
