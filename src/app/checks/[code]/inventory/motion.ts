/** The inventory's hand-run motion: transform and opacity only, and none of it when the phone asks for less. */
const OUT = "cubic-bezier(.22, 1, .36, 1)"

function still(): boolean {
  return typeof window === "undefined" || (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false)
}

export function glide(el: Element | null | undefined, frames: Keyframe[], ms: number): Animation | null {
  return el && typeof el.animate === "function" && !still() ? el.animate(frames, { duration: ms, easing: OUT }) : null
}

/**
 * The item on screen is about to be replaced by another: a picture of it is
 * left behind that slides out as the new one slides in, while the bars above
 * and the pad below stay under the thumb. `dir` is the way the new one comes from.
 */
export function slideAway(box: HTMLElement | null, dir: "next" | "back"): void {
  const old = box?.querySelector<HTMLElement>(".cki-itw:not(.cki-ghost)")
  if (!box || !old || still()) return
  const ghost = old.cloneNode(true) as HTMLElement
  ghost.classList.add("cki-ghost")
  ghost.setAttribute("aria-hidden", "true")
  ghost.inert = true
  ghost.style.height = `${old.offsetHeight}px`
  for (const e of ghost.querySelectorAll("[id]")) e.removeAttribute("id")
  box.append(ghost)
  const [from, to] = [old.firstElementChild, ghost.firstElementChild]
  if (from && to) to.scrollTop = from.scrollTop
  const a = glide(ghost, [{ transform: "none", opacity: 1 }, { transform: `translateX(${dir === "next" ? -100 : 100}%)`, opacity: 0.4 }], 280)
  if (!a) return ghost.remove()
  a.onfinish = a.oncancel = () => ghost.remove()
}

/** The row's picture grows into the item's. The boxes round it let it out while it does. */
export function growFrom(pic: HTMLElement | null, from: DOMRect | null): void {
  if (!pic || !from) return
  const to = pic.getBoundingClientRect()
  const a = glide(pic, [{ transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width})` }, { transform: "none" }], 320)
  if (!a) return
  const round = [pic.closest<HTMLElement>(".cki-itw"), pic.closest<HTMLElement>(".cki-it")]
  for (const e of round) e?.style.setProperty("overflow", "visible")
  a.onfinish = a.oncancel = () => {
    for (const e of round) e?.style.removeProperty("overflow")
  }
}

/** No: a shake, seen and felt. */
export function shake(el: Element | null): void {
  glide(el, [0, -8, 8, -8, 8, 0].map((x) => ({ transform: `translateX(${x}px)` })), 320)
  buzz([20, 40, 20])
}

export function buzz(pattern: number | number[]): void {
  try {
    navigator.vibrate?.(pattern)
  } catch {
    // A phone that does not buzz.
  }
}
