/**
 * Health rules for the Harri refresh-token rotation chain.
 *
 * Context (incident 2026-08-12): the weekly rotation pushed a fresh token to
 * `.env.local` and Vercel but failed the GitHub leg with `401 Bad credentials`
 * for three straight weeks — and still printed "Done!" and exited 0. The daily
 * heartbeat stayed green the whole time, because it only ever asked "is the
 * token alive today?". It never asked "can we still renew it?". A token can be
 * perfectly alive and already doomed; that was exactly the state we were in.
 *
 * Cognito does NOT rotate refresh tokens for this pool — a REFRESH_TOKEN_AUTH
 * call returns only AccessToken/IdToken (verified 2026-08-12). So the 30-day
 * clock runs from *issuance*, not last use, and a real browser login is the
 * only way to renew. That makes "how long since rotation last landed in CI"
 * the number that actually predicts an outage.
 *
 * Pure functions only — no network, no fs — so the rules are unit-testable
 * without a Harri login.
 */

/** Cognito refresh-token lifetime for Harri's pool (days). */
export const TOKEN_LIFETIME_DAYS = 30
/** Start warning once rotation hasn't landed in this many days. */
export const WARN_AGE_DAYS = 21
/** Hard-fail (open an incident) at this age — leaves ~4 days of runway. */
export const CRITICAL_AGE_DAYS = 26

const MS_PER_DAY = 86_400_000

type HealthLevel = "ok" | "warn" | "critical"

type AgeVerdict = {
  /** Days since the token last landed in the GitHub Actions secret. */
  ageDays: number
  /** Days remaining before the 30-day Cognito expiry. Negative = already dead. */
  daysUntilExpiry: number
  level: HealthLevel
  message: string
}

/**
 * Classify the age of the last successfully-landed token.
 *
 * We use the GitHub Actions secret's `updated_at` as the issuance proxy: the
 * refresh token itself is opaque (not a JWT), so it carries no readable expiry.
 * That timestamp is also the more useful signal — it measures the last time the
 * *whole rotation chain* succeeded, which is the thing that breaks.
 */
export function classifyTokenAge(updatedAt: string | Date, now: Date = new Date()): AgeVerdict {
  const stamp = updatedAt instanceof Date ? updatedAt : new Date(updatedAt)
  if (Number.isNaN(stamp.getTime())) {
    return {
      ageDays: Number.NaN,
      daysUntilExpiry: Number.NaN,
      level: "critical",
      message: `cannot parse secret timestamp ${JSON.stringify(String(updatedAt))} — unable to tell how close the token is to expiry`,
    }
  }

  const ageDays = (now.getTime() - stamp.getTime()) / MS_PER_DAY
  const daysUntilExpiry = TOKEN_LIFETIME_DAYS - ageDays
  const age = ageDays.toFixed(1)
  const left = daysUntilExpiry.toFixed(1)

  if (ageDays >= CRITICAL_AGE_DAYS) {
    return {
      ageDays,
      daysUntilExpiry,
      level: "critical",
      message: `token in GitHub Actions is ${age}d old (~${left}d before the ${TOKEN_LIFETIME_DAYS}d Cognito expiry). Rotation has not landed in CI since ${stamp.toISOString()} — run scripts/rotate-harri-token.sh and confirm the GitHub leg reports ok.`,
    }
  }
  if (ageDays >= WARN_AGE_DAYS) {
    return {
      ageDays,
      daysUntilExpiry,
      level: "warn",
      message: `token in GitHub Actions is ${age}d old (~${left}d of runway). Still valid, but rotation should land soon — the weekly timer has had chances and hasn't taken them.`,
    }
  }
  return {
    ageDays,
    daysUntilExpiry,
    level: "ok",
    message: `token in GitHub Actions is ${age}d old (~${left}d of runway).`,
  }
}

// --- the owner's countdown (#383) -------------------------------------------
//
// Labor stopped for a week in Dec 2026 (Dec 4-11) because the sign-in ran out
// and the only warning was a GitHub issue nobody reads. From day 22 the owner
// gets one plain email a day, and Monitoring says how many days are left.

/** From this many days after a renewal the owner is emailed, once a day. */
export const REMIND_AGE_DAYS = 22
/** The one command the owner runs, in the dashboard folder on their computer. */
export const RENEW_COMMAND = "npx tsx scripts/refresh-harri-jwt.ts"
/** JobRun name the daily heartbeat records the renewal date under. */
export const SIGNIN_AGE_JOB = "harri.signin-age"

export type SigninCountdown = {
  /** When the sign-in was last renewed (the GitHub secret's `updated_at`), ISO. */
  renewedAt: string
  /** Whole days left before the 30-day expiry; 0 once it has run out. */
  daysLeft: number
  /** True from REMIND_AGE_DAYS after the renewal: email the owner. */
  remind: boolean
  /** "Harri sign-in: 8 days left" */
  words: string
}

export function signinCountdown(renewedAt: string | Date, now: Date = new Date()): SigninCountdown | null {
  const stamp = renewedAt instanceof Date ? renewedAt : new Date(renewedAt)
  if (Number.isNaN(stamp.getTime())) return null
  const ageDays = (now.getTime() - stamp.getTime()) / MS_PER_DAY
  // Rounded up: on day 29.5 there is still part of a day, and "ran out" is
  // said only once the 30 days have passed.
  const daysLeft = ageDays >= TOKEN_LIFETIME_DAYS ? 0 : Math.max(1, Math.ceil(TOKEN_LIFETIME_DAYS - ageDays))
  return {
    renewedAt: stamp.toISOString(),
    daysLeft,
    remind: ageDays >= REMIND_AGE_DAYS,
    words: daysLeft === 0 ? "Harri sign-in: ran out" : `Harri sign-in: ${daysLeft} ${daysLeft === 1 ? "day" : "days"} left`,
  }
}

/** The owner's reminder, in plain words. */
export function signinReminderEmail(c: SigninCountdown): { subject: string; text: string; html: string } {
  const when = c.daysLeft === 0 ? "has run out" : `runs out in ${c.daysLeft} ${c.daysLeft === 1 ? "day" : "days"}`
  const subject = c.daysLeft === 0 ? "Your Harri sign-in has run out" : `Your Harri sign-in runs out in ${c.daysLeft} ${c.daysLeft === 1 ? "day" : "days"}`
  const lines = [
    `Your Harri sign-in ${when}. Labor numbers will stop until it is renewed.`,
    "",
    "On your computer, in the dashboard folder, run:",
    RENEW_COMMAND,
    "",
    "It opens Harri, you sign in once, and the dashboard picks up the new sign-in by itself. This email stops once it is renewed.",
  ]
  const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  const html =
    `<p>Your Harri sign-in <strong>${esc(when)}</strong>. Labor numbers will stop until it is renewed.</p>` +
    `<p>On your computer, in the dashboard folder, run:</p><p><code>${esc(RENEW_COMMAND)}</code></p>` +
    "<p>It opens Harri, you sign in once, and the dashboard picks up the new sign-in by itself. This email stops once it is renewed.</p>"
  return { subject, text: lines.join("\n"), html }
}

// --- rotation leg accounting -------------------------------------------------

// The leg rules are not Harri-specific — the same silent-failure shape turned
// up in the Otter rotation the next day — so they live in `rotation-health.ts`
// and this module keeps the Harri-shaped wrapper its callers already use.
import { summarizeLegs, type LegSpec, type LegStatus } from "./rotation-health"

export type { LegStatus }
export type LegName = "envLocal" | "vercel" | "github"

const LEG_LABELS: Record<LegName, string> = {
  envLocal: ".env.local",
  vercel: "Vercel",
  github: "GitHub Actions",
}

type RotationVerdict = {
  /** True only when every required leg landed. Drives the process exit code. */
  ok: boolean
  /** Required legs that did not land, with the reason baked into the status. */
  problems: Array<{ leg: LegName; status: LegStatus }>
  /** Human-readable summary, one line per leg. */
  lines: string[]
}

/**
 * Decide whether a Harri rotation actually succeeded.
 *
 * The old script treated "skipped" and "failed" alike — both just logged and
 * carried on to print "Done!". Both are now failures when the leg is required,
 * because an unattended weekly rotation has nobody reading the log: the only
 * signal that escapes is the exit code.
 */
export function summarizeRotation(
  legs: Record<LegName, LegStatus>,
  required: LegName[],
): RotationVerdict {
  const requiredSet = new Set(required)
  const specs: LegSpec[] = (Object.keys(LEG_LABELS) as LegName[]).map((leg) => ({
    name: leg,
    label: LEG_LABELS[leg],
    status: legs[leg],
    required: requiredSet.has(leg),
  }))

  const verdict = summarizeLegs(specs)
  return {
    ok: verdict.ok,
    problems: verdict.problems.map((p) => ({ leg: p.leg as LegName, status: p.status })),
    lines: verdict.lines,
  }
}
