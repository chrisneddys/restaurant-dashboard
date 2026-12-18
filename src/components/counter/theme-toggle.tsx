"use client"

import { useCounterTheme, type Theme } from "./theme-provider"
import { radioKeys } from "./ui/keys"

/**
 * The theme control, as a `.seg` — the prototype's own segmented control
 * (counter-prototype.html line 206), the same one the date control and the
 * view switchers use, so a preference reads like every other choice on a
 * Counter page rather than like a widget from somewhere else.
 *
 * Three options (#358, owner-approved 2026-12-16): Light, Dark and Auto,
 * which follows the phone or computer. The stored default "system" is still
 * light (counter.css pins `:root { color-scheme: light }`), so it is shown as
 * Light and choosing Light writes "light" explicitly; Auto is its own stored
 * value, "auto", which sets `color-scheme: light dark` and so resolves the
 * same light-dark() tokens an explicit Dark does.
 *
 * The switch itself is Tier 4 motion: `data-theme-switching` on `<html>`
 * for 320ms lets every colour cross-fade (counter-components.css (repairs)) instead of
 * cutting; reduced motion drops the transition and the cut is the design.
 */

const OPTIONS: Array<{ value: Exclude<Theme, "system">; label: string; title?: string }> = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "auto", label: "Auto", title: "Follows your phone or computer" },
]

const SWITCH_MS = 320

function ThemeToggle() {
  const { theme, setTheme } = useCounterTheme()
  const shown: Exclude<Theme, "system"> = theme === "system" ? "light" : theme

  function choose(next: Exclude<Theme, "system">) {
    if (next === shown) return
    const root = document.documentElement
    root.setAttribute("data-theme-switching", "")
    window.setTimeout(() => root.removeAttribute("data-theme-switching"), SWITCH_MS)
    setTheme(next)
  }

  return (
    <div className="seg" role="radiogroup" aria-label="Theme" onKeyDown={radioKeys}>
      {OPTIONS.map(({ value, label, title }) => (
        <button
          key={value}
          type="button"
          role="radio"
          aria-checked={shown === value}
          tabIndex={shown === value ? 0 : -1}
          title={title}
          onClick={() => choose(value)}
        >
          {label}
        </button>
      ))}
    </div>
  )
}

/**
 * The control on a `.kv` row, so Settings can put it under Timezone and the
 * other preferences without a second layout for the one row that is live.
 */
export function ThemeRow() {
  return (
    <div className="kv">
      <div>
        <span>Theme</span>
        <ThemeToggle />
      </div>
    </div>
  )
}
