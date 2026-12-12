/**
 * Exact addition of decimal text, converted to a double once at the end.
 *
 * The database sums float8 money columns as `numeric` (see `loadDailyFoodCost`
 * in `src/app/actions/store/pnl-actions.ts` for why) and sends each sum back as
 * text. When JS then has to add several of those sums together, adding the
 * `Number`s would round at every step, and the result would depend on the order
 * of the additions. Adding the text here is exact (BigInt), so the total is the
 * nearest double to the exact decimal, whatever order the parts arrive in.
 *
 * Input is Postgres `numeric` output: an optional minus sign, digits, an
 * optional fraction, no exponent. `null`/`undefined` (a SUM over no rows) adds
 * nothing. Anything else ("NaN", "Infinity") cannot be held exactly; it is
 * added as a double, so it still reads NaN or Infinity in the result.
 */
const DECIMAL = /^(-?)(\d+)(?:\.(\d+))?$/

export class DecimalSum {
  private units = 0n
  private scale = 0
  private special = 0

  add(text: string | null | undefined): this {
    if (text == null) return this
    const m = DECIMAL.exec(text.trim())
    if (!m) {
      this.special += Number(text)
      return this
    }
    const [, sign, int, frac = ""] = m
    let units = BigInt(int + frac)
    if (sign) units = -units
    if (frac.length > this.scale) {
      this.units *= 10n ** BigInt(frac.length - this.scale)
      this.scale = frac.length
    } else if (frac.length < this.scale) {
      units *= 10n ** BigInt(this.scale - frac.length)
    }
    this.units += units
    return this
  }

  /** The exact sum as decimal text. */
  toString(): string {
    const neg = this.units < 0n
    const digits = (neg ? -this.units : this.units).toString().padStart(this.scale + 1, "0")
    const body =
      this.scale === 0
        ? digits
        : `${digits.slice(0, digits.length - this.scale)}.${digits.slice(digits.length - this.scale)}`
    return (neg ? "-" : "") + body
  }

  /** The nearest double to the exact sum: the one rounding. */
  toNumber(): number {
    const exact = Number(this.toString())
    return this.special === 0 ? exact : exact + this.special
  }
}

/** The exact sum of `texts`, as the nearest double. */
export function sumDecimalText(texts: Iterable<string | null | undefined>): number {
  const s = new DecimalSum()
  for (const t of texts) s.add(t)
  return s.toNumber()
}
