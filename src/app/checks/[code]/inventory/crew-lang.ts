import type { Lang } from "@/components/count-flow/text"

/** The same key the daily check page keeps, so a phone set to Spanish there opens in Spanish here. */
const LANG_KEY = "checks.lang"
const LANG_EVENT = "checks-lang"

/** The pick made while the phone would not keep it (private mode): it lasts as long as the page. */
let picked: Lang | null = null

export function readLang(): Lang {
  if (picked) return picked
  try {
    const stored = window.localStorage.getItem(LANG_KEY)
    if (stored === "en" || stored === "es") return stored
  } catch {
    // Private mode: fall through to the phone's language.
  }
  return navigator.language?.toLowerCase().startsWith("es") ? "es" : "en"
}

export function subscribeLang(onChange: () => void): () => void {
  window.addEventListener(LANG_EVENT, onChange)
  window.addEventListener("storage", onChange)
  return () => {
    window.removeEventListener(LANG_EVENT, onChange)
    window.removeEventListener("storage", onChange)
  }
}

export function pickLang(l: Lang): void {
  try {
    window.localStorage.setItem(LANG_KEY, l)
    picked = null
  } catch {
    picked = l
  }
  window.dispatchEvent(new Event(LANG_EVENT))
}
