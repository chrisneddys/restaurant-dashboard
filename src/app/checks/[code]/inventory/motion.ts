/** The crew phone's hand-run motion: transform and opacity only, and none of it when the phone asks for less. */
const OUT = "cubic-bezier(.22, 1, .36, 1)"

function still(): boolean {
  return typeof window === "undefined" || (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false)
}

export function glide(el: Element | null | undefined, frames: Keyframe[], ms: number): Animation | null {
  return el && typeof el.animate === "function" && !still() ? el.animate(frames, { duration: ms, easing: OUT }) : null
}

/**
 * The item on screen is about to be replaced by another: a picture of it is
 * left behind that slides out as the new one slides in. `dir` is the way the
 * new one comes from.
 */
export function slideAway(box: HTMLElement | null, dir: "next" | "back"): void {
  const old = box?.querySelector(".cki-it")
  if (!box || !old || still()) return
  const ghost = old.cloneNode(true) as HTMLElement
  ghost.classList.add("cki-ghost")
  ghost.setAttribute("aria-hidden", "true")
  ghost.inert = true
  for (const e of ghost.querySelectorAll("[id]")) e.removeAttribute("id")
  box.append(ghost)
  ghost.scrollTop = old.scrollTop
  const a = glide(ghost, [{ transform: "none", opacity: 1 }, { transform: `translateX(${dir === "next" ? -100 : 100}%)`, opacity: 0.4 }], 280)
  if (!a) return ghost.remove()
  a.onfinish = a.oncancel = () => ghost.remove()
}

export function buzz(pattern: number | number[]): void {
  try {
    navigator.vibrate?.(pattern)
  } catch {
    // A phone that does not buzz.
  }
}
