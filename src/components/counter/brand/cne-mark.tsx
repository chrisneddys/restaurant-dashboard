import type { CSSProperties } from "react"

/**
 * `CneMark` — the CNE AI mark: the C, N and E of the real Chris N Eddy's
 * lettering with a small "AI" tag tucked at the upper right like a
 * superscript (approved 2026-12-20, `.mk` in the mock-ups).
 *
 * The letters are the restaurant's own artwork (`public/brand/cne-*.webp`),
 * not a font, so the mark looks the same everywhere it is drawn. Each image
 * carries its real width and height for the requested `height`, so nothing
 * moves when the files arrive. The N is drawn at 63% of the mark's height and
 * tucked into its neighbours, as the lettering on the sign is.
 *
 * Every length inside is in `em`, and the mark's font-size IS its height: one
 * inline number sizes the whole thing, and the stylesheet reads no custom
 * property a caller has to remember to set.
 *
 * The "AI" tag overhangs the letters to the right by about 0.6 of the height,
 * like a superscript; leave that room beside the mark.
 *
 * Motion (all transform-only, all off under prefers-reduced-motion — the
 * stylesheet opts in under `no-preference`, so a reduced-motion reader sees
 * the still mark):
 * - `breathe` — a slow idle scale.
 * - `hop` — the three letters hop in turn: thinking.
 * - `talk` — the letters squash like a voice level: speaking.
 *
 * Styles: `.cne-mark` in `src/styles/counter-components.css`.
 */

/** Natural pixel sizes of the three letter files in `public/brand/`. */
const C = { src: "/brand/cne-c.webp", w: 133, h: 251 }
const N = { src: "/brand/cne-n.webp", w: 117, h: 158 }
const E = { src: "/brand/cne-e.webp", w: 129, h: 252 }

/** The N's height as a share of the mark's, from the approved `.mk .n`. */
const N_SCALE = 0.63

export type CneMarkMotion = "none" | "breathe" | "hop" | "talk"

export function CneMark({
  height,
  ai = true,
  motion = "none",
  className,
}: {
  height: number
  ai?: boolean
  motion?: CneMarkMotion
  className?: string
}) {
  const nH = round(height * N_SCALE)
  const style: CSSProperties = { height, fontSize: height }
  return (
    <span
      className={className ? `cne-mark ${className}` : "cne-mark"}
      data-motion={motion === "none" ? undefined : motion}
      role="img"
      aria-label="CNE AI"
      style={style}
    >
      <img src={C.src} alt="" width={round((height * C.w) / C.h)} height={height} decoding="async" draggable={false} />
      <img
        className="cne-mark__n"
        src={N.src}
        alt=""
        width={round((nH * N.w) / N.h)}
        height={nH}
        decoding="async"
        draggable={false}
      />
      <img src={E.src} alt="" width={round((height * E.w) / E.h)} height={height} decoding="async" draggable={false} />
      {ai ? (
        <span className="cne-mark__ai" aria-hidden="true">
          AI
        </span>
      ) : null}
    </span>
  )
}

/** HTML's width/height attributes are whole pixels; the CSS sizes by height. */
function round(n: number) {
  return Math.max(1, Math.round(n))
}
