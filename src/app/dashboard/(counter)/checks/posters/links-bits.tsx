import type { ReactNode } from "react"
import type { ActionResult } from "@/lib/counter/actions/checks"

/** Runs one save and says what happened, with a way back where there is one. */
export type LinksSave = (
  key: string,
  work: () => Promise<ActionResult>,
  opts?: { optimistic?: () => void; said?: string; undo?: () => void; onDone?: () => void },
) => void

const PATHS = {
  print: "M7 9V4h10v5M7 17H4V9h16v8h-3M7 14h10v6H7z",
  copy: "M9 9h11v11H9zM5 15H4V4h11v1",
  up: "M12 20V5M6 11l6-6 6 6",
} as const

export function LinksIcon({ name }: { name: keyof typeof PATHS }) {
  return (
    <svg className="ckk-i" width={20} height={20} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={PATHS[name]} />
    </svg>
  )
}

export function PaneHead({ title, sub, children }: { title: string; sub: string; children?: ReactNode }) {
  return (
    <div className="ckk-head">
      <div>
        <b>{title}</b>
        <small>{sub}</small>
      </div>
      {children}
    </div>
  )
}
