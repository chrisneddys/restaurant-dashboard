"use client"

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react"
import { BROWSER_CHROME_DARK, BROWSER_CHROME_LIGHT } from "@/lib/browser-chrome-colour"

/**
 * "system" is the stored default and means light (the :root pin in
 * counter.css). "auto" is the owner-chosen "follow my phone" (#358): it sets
 * `color-scheme: light dark` inline, so every light-dark() token follows the
 * device, the same tokens an explicit "dark" resolves.
 */
export type Theme = "light" | "dark" | "system" | "auto"

const STORAGE_KEY = "counter-theme"

interface ThemeContextValue {
  theme: Theme
  resolved: "light" | "dark"
  setTheme: (t: Theme) => void
}

const ThemeContext = createContext<ThemeContextValue | null>(null)

/** localStorage throws outright in some embedded contexts, so every access is guarded. */
function readStored(): Theme {
  try {
    const v = localStorage.getItem(STORAGE_KEY)
    return v === "light" || v === "dark" || v === "system" || v === "auto" ? v : "system"
  } catch {
    return "system"
  }
}

function writeStored(t: Theme): void {
  try {
    localStorage.setItem(STORAGE_KEY, t)
  } catch {
    /* a viewer with site data blocked still gets a working page, just not a remembered one */
  }
}

/**
 * "system" stamps NOTHING, so bare :root (color-scheme: light dark, resolving
 * every light-dark() token against the OS preference) does the work. An
 * explicit choice stamps data-theme (decorative — nothing in CSS reads it,
 * kept for e2e selectors) and sets color-scheme inline, which overrides the
 * :root default in both directions.
 */
function applyTheme(t: Theme, systemDark: boolean): void {
  const root = document.documentElement
  if (t === "system") {
    root.removeAttribute("data-theme")
    root.style.colorScheme = ""
  } else {
    root.setAttribute("data-theme", t)
    root.style.colorScheme = t === "auto" ? "light dark" : t
  }
  syncChromeColour(t === "dark" || (t === "auto" && systemDark))
}

/**
 * The browser's own chrome follows the app's theme, not the OS: the phone
 * layout's `theme-color` tags carry an OS media query, so a dark phone painted
 * a dark bar over a light page and the reverse. "system" is light here (the
 * :root pin in counter.css), so only an explicit dark choice, or "auto" on a
 * device set to dark, is dark. Every
 * tag gets the one colour, whatever its media query.
 */
function syncChromeColour(dark: boolean): void {
  const colour = dark ? BROWSER_CHROME_DARK : BROWSER_CHROME_LIGHT
  for (const m of document.querySelectorAll('meta[name="theme-color"]')) m.setAttribute("content", colour)
}

export function CounterThemeProvider({ children }: { children: React.ReactNode }) {
  // Both initialisers are SSR-safe constants, not client-only reads. This is
  // the same shape (and the same fix) as use-reduced-motion.ts: reading
  // localStorage or matchMedia during render makes the server's answer
  // (neither exists there) and the client's first render disagree, and that
  // exact split is what produced real, reproduced-every-time hydration
  // failures in useCountUp and useEntry — React discarded and remounted the
  // subtree because the first client commit didn't match the server markup.
  // "system"/false are also what themeNoFlashScript's absence of a stamp
  // implies, so React's first render agrees with the DOM the script left
  // behind for the "system" case without needing to read anything.
  //
  // themeNoFlashScript already stamps data-theme on <html> before React ever
  // renders (for an explicit light/dark choice). React's first render must
  // NOT try to read that stamp back to "agree" with it — that would just be
  // this same bug in a new costume. Instead, the mount effect below is the
  // one and only place a client-only value is allowed to reach `theme` or
  // `systemDark`, exactly mirroring useReducedMotion's effect.
  const [theme, setThemeState] = useState<Theme>("system")
  const [systemDark, setSystemDark] = useState<boolean>(false)

  useEffect(() => {
    applyTheme(theme, systemDark)
  }, [theme, systemDark])

  // The one and only place a client-only value is allowed to reach `theme`
  // or `systemDark` — mirrors useReducedMotion's mount effect. Reconciles
  // the real stored choice and the real OS preference once, post-mount,
  // then keeps listening for OS preference changes.
  useEffect(() => {
    setThemeState(readStored())
    if (typeof matchMedia !== "function") return
    const mq = matchMedia("(prefers-color-scheme: dark)")
    setSystemDark(mq.matches)
    const onChange = () => setSystemDark(mq.matches)
    mq.addEventListener("change", onChange)
    return () => mq.removeEventListener("change", onChange)
  }, [])

  const setTheme = useCallback((t: Theme) => {
    setThemeState(t)
    writeStored(t)
  }, [])

  const value = useMemo<ThemeContextValue>(
    () => ({
      theme,
      resolved: theme === "system" || theme === "auto" ? (systemDark ? "dark" : "light") : theme,
      setTheme,
    }),
    [theme, systemDark, setTheme],
  )

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
}

export function useCounterTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext)
  if (!ctx) throw new Error("useCounterTheme must be used inside CounterThemeProvider")
  return ctx
}

/**
 * Runs before first paint. Without it an explicit dark choice paints light for
 * one frame on every navigation that reloads the document.
 */
export const themeNoFlashScript = `
try {
  var t = localStorage.getItem("counter-theme");
  if (t === "light" || t === "dark" || t === "auto") {
    document.documentElement.setAttribute("data-theme", t);
    document.documentElement.style.colorScheme = t === "auto" ? "light dark" : t;
  }
  var d = t === "dark" || (t === "auto" && window.matchMedia && matchMedia("(prefers-color-scheme: dark)").matches);
  var c = d ? "${BROWSER_CHROME_DARK}" : "${BROWSER_CHROME_LIGHT}";
  var ms = document.querySelectorAll('meta[name="theme-color"]');
  for (var i = 0; i < ms.length; i++) ms[i].setAttribute("content", c);
} catch (e) {}
`
