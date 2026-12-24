/** The few line icons Store checks Today draws, in the text's colour. */
const PATHS = {
  tick: { w: 3.4, d: <path d="M5 12.5l4.5 4.5L19 7.5" /> },
  cross: { w: 2.4, d: <path d="M6 6l12 12M18 6L6 18" /> },
  more: { w: 3.4, d: <path d="M5 12h.01M12 12h.01M19 12h.01" /> },
  plus: { w: 2.4, d: <path d="M12 5v14M5 12h14" /> },
  send: { w: 2.6, d: <path d="M12 19V5M6 11l6-6 6 6" /> },
  back: { w: 2.4, d: <path d="M15 5l-7 7 7 7" /> },
  camera: { w: 2, d: <><path d="M3 8h4l2-3h6l2 3h4v11H3z" /><circle cx="12" cy="13" r="3.6" /></> },
  task: { w: 2, d: <><circle cx="12" cy="12" r="9" /><path d="M8 12.5l2.7 2.7L16 9.5" /></> },
  stores: { w: 2, d: <path d="M4 10v9h16v-9M3 10l2-5h14l2 5zM10 19v-5h4v5" /> },
} as const

export function Icon({ name }: { name: keyof typeof PATHS }) {
  const p = PATHS[name]
  return (
    <svg className="cks-i" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={p.w} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {p.d}
    </svg>
  )
}
