/**
 * The editor's outline while it loads, the same boxes in the same places as
 * the page that replaces it (store row, the two check cards, the tabs, two
 * sections of one-line tasks and the task column), so nothing moves when
 * the list lands. No hooks: `loading.tsx` draws it too.
 */
export function EditorSkeleton({ phone = false }: { phone?: boolean }) {
  const line = (w: string) => <span className="skb skb-line" style={{ width: w, display: "block" }} />
  // Heights measured off the loaded page (desk 1440 wide, phone 390), so the
  // swap moves nothing: the phone's store row and section head wrap to two lines.
  const section = (rows: number) => (
    <div className="ckl-sec">
      <div className="ckl-sec__head" style={{ minHeight: phone ? 157 : 56 }}>
        {line("40%")}
      </div>
      <div className="ckl-rows">
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className="ckl-row">
            {line(`${45 + ((i * 17) % 35)}%`)}
          </div>
        ))}
      </div>
      <div className="ckl-add" style={{ minHeight: 44 }} />
    </div>
  )
  return (
    <div className="ckl" data-phone={phone ? "" : undefined} role="status" aria-busy="true">
      <span className="sr-only">Loading</span>
      <div className="ckl-bar" style={{ minHeight: phone ? 102 : 36 }}>
        {line("180px")}
      </div>
      <div className="ckl-cards">
        {[0, 1].map((i) => (
          <div key={i} className="ckl-card" style={{ height: phone ? 67 : 87 }}>
            <div style={{ display: "grid", gap: 8, flex: 1 }}>
              {line("35%")}
              {line("80%")}
            </div>
          </div>
        ))}
      </div>
      {/* Phone: the tab row overlaps the gaps around it, so 51 keeps the list in place. */}
      <div className="cu-tabs" style={{ height: phone ? 51 : 32 }} />
      <div className="ckl-work">
        <div className="ckl-list">
          {section(4)}
          {section(3)}
        </div>
        {!phone && (
          <div className="ckl-side">
            <p className="ckl-side__empty">Pick a task to change its name, photo rule, steps and how-to photos.</p>
          </div>
        )}
      </div>
    </div>
  )
}
