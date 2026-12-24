/** How many are new, as a small red number. Nothing at zero. */
export function Count({ n }: { n: number }) {
  return n > 0 ? (
    <span className="ct-count" aria-label={`${n} new`}>
      {n}
    </span>
  ) : null
}
