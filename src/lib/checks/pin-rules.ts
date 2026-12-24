/** The PIN rules both the server and the Crew & PINs page follow. No server imports: the browser loads this. */

/** Repeats (1111) and runs (1234, 4321) are the first thing anyone tries. */
export function isWeakPin(pin: string): boolean {
  if (/^(\d)\1{3}$/.test(pin)) return true
  const d = pin.split("").map(Number)
  const up = d.every((v, i) => i === 0 || v === d[i - 1] + 1)
  const down = d.every((v, i) => i === 0 || v === d[i - 1] - 1)
  return up || down
}
