"use client"

import { useId, type TextareaHTMLAttributes } from "react"

/**
 * Small pieces the editor's files share: the text box that grows with its
 * words (alone, or under its label), the icons the shared kit has no drawing
 * for, and the temperature tag crew see.
 */

/**
 * A text box that grows a line at a time as the words wrap, so a long task
 * name or step is read in full, never clipped. `field-sizing: content` does
 * it where the browser has it; elsewhere the wrapper mirrors the words in an
 * invisible copy that sizes the grid cell both share (counter-checklists.css).
 */
export function GrowText({ value, className, ...rest }: Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "value" | "rows"> & { value: string }) {
  return (
    <span className={`cle-grow${className ? ` ${className}` : ""}`} data-v={value}>
      <textarea {...rest} rows={1} value={value} className="cle-field" />
    </span>
  )
}

/** One line of words under its label. Return and pasted line breaks become spaces: a name is one line. */
export function Field({ label, value, placeholder, bad, autoFocus, onChange }: { label: string; value: string; placeholder: string; bad?: boolean; autoFocus?: boolean; onChange: (v: string) => void }) {
  const id = useId()
  return (
    <div className="cle-f">
      <label htmlFor={id}>{label}</label>
      <GrowText id={id} value={value} placeholder={placeholder} aria-invalid={bad || undefined} data-autofocus={autoFocus ? "" : undefined} onChange={(e) => onChange(e.target.value.replace(/\s*\r?\n\s*/g, " "))} />
    </div>
  )
}

const PATHS = {
  pen: "M4 20l1-4L16 5l3 3L8 19z",
  up: "M12 19V5M6 11l6-6 6 6",
  down: "M12 5v14M6 13l6 6 6-6",
  bin: "M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13",
  eye: "M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
  copy: "M9 9h11v11H9zM5 15H4V4h11v1",
  power: "M12 4v7M7 7a7 7 0 1 0 10 0",
  list: "M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01",
  minus: "M5 12h14",
} as const

export type GlyphName = keyof typeof PATHS

export function Glyph({ name, size = 20 }: { name: GlyphName; size?: number }) {
  return (
    <svg className="ckk-i" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={PATHS[name]} />
    </svg>
  )
}

/** A temperature as crew's list finds it ("375°", "350 °F"). Same pattern as the crew page's `StepText`. */
const TEMP = /(\d{2,3}\s?°F?)/

export function tempsIn(text: string): string[] {
  return text
    .split(TEMP)
    .filter((_, n) => n % 2 === 1)
    .map((t) => t.replace(/\s/g, ""))
}

/** A step's words with each temperature in a tag, as crew see it. */
export function StepWords({ text }: { text: string }) {
  return (
    <>
      {text.split(TEMP).map((p, n) =>
        n % 2 === 1 ? (
          <b key={n} className="cle-temp">
            {p.replace(/\s/g, "")}
          </b>
        ) : (
          p
        ),
      )}
    </>
  )
}
