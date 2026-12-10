import Image from "next/image"
import logo from "../../../../public/logo-wordmark.png"

/**
 * The mark, drawn as the prototype draws it: `<img class="logo">` inside a
 * `.login__logo` or `.rail__logo`, sized by the sheet.
 *
 * There used to be a `Wordmark` beside this that set the name in the display
 * face instead. It was written because `Rail` recorded "we have no logo asset"
 * — and that was never true; `public/logo.png` has been in the tree since the
 * first commit. Every slot it stood in now draws the mark, so it is gone. Note
 * 15 is the reason the difference matters: "the wordmark is the palette's
 * alibi", the red and the signal yellow read as a designer's choice until the
 * mark sits next to them, and an alibi has to be the real thing.
 *
 * The source is `logo.png` cropped to its own alpha bounds (1280x726 of mostly
 * nothing -> 957x253) and quantised to the 64 colours three-colour flat art
 * needs: 168 KB -> 23 KB, before `next/image` has served a byte of it.
 *
 * `width` because the design sizes this differently in each slot — 236px on
 * the desk's sign-in, 190px on the phone's — and `.login__logo .logo` already
 * states the desk's, so the default matches the sheet and only the phone
 * passes anything.
 *
 * `priority` defaults on because every screen that draws this today is a bare
 * auth page where the mark is the largest thing above the fold, and therefore
 * the LCP candidate. A slot where it is chrome rather than the subject should
 * pass `priority={false}`.
 */
export function Logo({
  width = 236,
  priority = true,
}: {
  width?: number
  priority?: boolean
}) {
  return (
    // `width`/`height` are the DRAWN size, so the srcset offers 1x/2x of that
    // (256w and 384w for the rail's 132px). Without them it was built from the
    // file's own 957px and every dashboard page loaded the 1080w copy, 1920w on a
    // retina screen, for a mark an eighth that wide.
    <Image
      className="logo"
      src={logo}
      alt="Chris N Eddy's"
      width={width}
      height={Math.round((width * logo.height) / logo.width)}
      style={{ width }}
      priority={priority}
    />
  )
}
