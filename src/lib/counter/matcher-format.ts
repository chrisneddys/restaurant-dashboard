import { money } from "@/lib/counter/format"

/**
 * A price per unit in words. Lives apart from `matcher.ts` because the
 * Matcher's client components call it, and `matcher.ts` reaches server-only
 * modules (Prisma) through the matching code it reuses.
 */
export function perUnitText(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return "—"
  if (v < 0.1) return `${(v * 100).toFixed(1)}¢`
  if (v < 1) return `${Math.round(v * 100)}¢`
  return money(v, { cents: true })
}
