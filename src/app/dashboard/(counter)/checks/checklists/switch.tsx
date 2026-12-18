/** An on/off switch: the knob slides (transform only), the words say the state. */
export function Switch({
  on,
  label,
  text,
  onToggle,
}: {
  on: boolean
  /** The whole sentence a screen reader hears, e.g. "Kitchen: on, crew see it". */
  label: string
  /** Words beside the switch, if any. */
  text?: string
  onToggle: () => void
}) {
  return (
    <button type="button" role="switch" className="ckl-switch" aria-checked={on} aria-label={label} onClick={onToggle}>
      {text && <span>{text}</span>}
      <i aria-hidden />
    </button>
  )
}
