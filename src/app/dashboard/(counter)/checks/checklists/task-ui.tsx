"use client"

import { useId, type ReactNode, type TextareaHTMLAttributes } from "react"

/**
 * Small pieces the task panel's files share: the on/off switch, the text box
 * that grows with its words, and the temperature tag crew see.
 */

/**
 * A text box that grows a line at a time as the words wrap, so a long task
 * name or step is read in full, never clipped. `field-sizing: content` does
 * it where the browser has it; elsewhere the wrapper mirrors the words in an
 * invisible copy that sizes the grid cell both share (counter-checks-task.css).
 */
export function GrowText({ value, className, ...rest }: Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "value" | "rows"> & { value: string }) {
  return (
    <span className={`ckt-grow${className ? ` ${className}` : ""}`} data-v={value}>
      <textarea {...rest} rows={1} value={value} className="ckt-field" />
    </span>
  )
}

/**
 * On and off, said in words beside it. The whole row is the control's label:
 * a `<label>` for the button, so a tap on the words flips it too (#423; the
 * 26 px switch was the only target on the row).
 */
export function Switch({
  title,
  hint,
  on,
  onToggle,
}: {
  title: string
  hint: ReactNode
  on: boolean
  onToggle: (on: boolean) => void
}) {
  const id = useId()
  return (
    <label className="ckt-switchrow" htmlFor={`${id}-s`}>
      <span className="ckt-switchrow__words">
        <b id={`${id}-t`}>{title}</b>
        <span id={`${id}-h`}>{hint}</span>
      </span>
      <button
        id={`${id}-s`}
        type="button"
        role="switch"
        aria-checked={on}
        aria-labelledby={`${id}-t`}
        aria-describedby={`${id}-h`}
        className="ckt-switch"
        onClick={() => onToggle(!on)}
      >
        <span aria-hidden />
      </button>
    </label>
  )
}

/** A temperature as crew's list finds it ("375°", "350 °F"). Same pattern as the crew page's `StepText`. */
export const TEMP = /(\d{2,3}\s?°F?)/

export function tempsIn(text: string): string[] {
  return text
    .split(TEMP)
    .filter((_, n) => n % 2 === 1)
    .map((t) => t.replace(/\s/g, ""))
}

/** A step's words with each temperature in a tag, as crew see it. */
export function StepWords({ text, tagClass = "ckt-temp" }: { text: string; tagClass?: string }) {
  const parts = text.split(TEMP)
  return (
    <>
      {parts.map((p, n) =>
        n % 2 === 1 ? (
          <b key={n} className={tagClass}>
            {p.replace(/\s/g, "")}
          </b>
        ) : (
          p
        ),
      )}
    </>
  )
}
