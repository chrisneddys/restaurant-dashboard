/** The line icons Inventory's pages draw, in the text's colour. */
const PATHS = {
  tick: { w: 3.4, d: <path d="M5 12.5l4.5 4.5L19 7.5" /> },
  cross: { w: 2.4, d: <path d="M6 6l12 12M18 6L6 18" /> },
  plus: { w: 2.4, d: <path d="M12 5v14M5 12h14" /> },
  minus: { w: 2.6, d: <path d="M5 12h14" /> },
  back: { w: 2.4, d: <path d="M15 5l-7 7 7 7" /> },
  next: { w: 2.4, d: <path d="M9 5l7 7-7 7" /> },
  find: { w: 2.2, d: <><circle cx="11" cy="11" r="6.5" /><path d="M16 16l4.5 4.5" /></> },
  clock: { w: 2, d: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7v5l3.5 2" /></> },
  phone: { w: 2, d: <><rect x="7" y="3" width="10" height="18" rx="2.5" /><path d="M11 18h2" /></> },
  copy: { w: 2, d: <><rect x="8" y="8" width="12" height="12" rx="2.5" /><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" /></> },
  list: { w: 2, d: <><rect x="5" y="4" width="14" height="17" rx="2.5" /><path d="M9 3h6v3H9zM9 11h6M9 15h4" /></> },
  warn: { w: 2, d: <><path d="M12 4l9 16H3z" /><path d="M12 10v4M12 17v.5" /></> },
} as const

export type IconName = keyof typeof PATHS

export function Icon({ name }: { name: IconName }) {
  const p = PATHS[name]
  return (
    <svg className="cks-i" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={p.w} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {p.d}
    </svg>
  )
}
