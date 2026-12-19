/**
 * Show each streamed section as soon as it arrives, not ~300 ms later.
 *
 * React 19.2's server renderer batches the reveal of streamed Suspense
 * boundaries: its inline `$RC` script holds a finished boundary until 300 ms
 * after the shell first painted (`$RT`, set by `requestAnimationFrame` right
 * after the shell), and 300 ms after each later reveal, so several can appear
 * together. When `$RT` is not a number it reveals on the next frame instead,
 * which is how React 19.1 and earlier behaved.
 *
 * On this app that batching was most of a page's load time. Measured on a
 * local production build (2026-12-19), /m and /m/checks had their whole HTML,
 * every section included, by 54-87 ms, and the skeletons stayed up until
 * 347-383 ms. Every Counter page streams its sections, so the 300 ms was paid
 * on nearly every page whose figures came back quickly, which is the common
 * case (Redis-cached figures).
 *
 * Batching exists so boundaries don't pop in one by one and push each other
 * around. Counter already prevents that its own way: `reveal-order.tsx` makes
 * sections appear strictly top to bottom, and every skeleton matches its
 * section's height. So `$RT` is pinned to `undefined` before any React script
 * runs (this goes first in <head>): the getter keeps the "next frame" path,
 * the setter drops React's writes.
 *
 * If a React upgrade renames `$RT`, this becomes a harmless no-op and the 300
 * ms comes back; `tests/lib/instant-reveal.test.ts` checks the installed
 * React still reads `$RT` that way.
 */
export const instantRevealScript =
  'try{Object.defineProperty(window,"$RT",{configurable:true,get:function(){},set:function(){}})}catch(e){}'
