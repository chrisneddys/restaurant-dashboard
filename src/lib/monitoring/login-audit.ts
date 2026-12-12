import { prisma } from "@/lib/prisma"
import type { LoginKind } from "@/generated/prisma/client"

// matches NextAuth jwt maxAge

type HeadersLike =
  | Headers
  | Record<string, string | string[] | undefined>
  | undefined
  | null

function pickHeader(h: HeadersLike, key: string): string | null {
  if (!h) return null
  if (typeof (h as Headers).get === "function") {
    return (h as Headers).get(key)
  }
  const raw = (h as Record<string, string | string[] | undefined>)[key.toLowerCase()]
  if (Array.isArray(raw)) return raw[0] ?? null
  return raw ?? null
}

/** Best-effort client IP from request headers. Returns null in local dev
 * where no upstream proxy is in front of Next. */
export function extractIp(headers: HeadersLike): string | null {
  const xff = pickHeader(headers, "x-forwarded-for")
  if (xff) return xff.split(",")[0]?.trim() || null
  return (
    pickHeader(headers, "x-vercel-forwarded-for") ||
    pickHeader(headers, "x-real-ip") ||
    null
  )
}

function extractUserAgent(headers: HeadersLike): string | null {
  return pickHeader(headers, "user-agent")
}

type LoginEventInput = {
  userId?: string | null
  emailTried: string
  kind: LoginKind
  headers?: HeadersLike
  ipAddress?: string | null
  userAgent?: string | null
}

const MAX_EMAIL_TRIED = 254

/** Write one login event. Never throws — auth path must not fail on audit. */
export async function recordLoginEvent(input: LoginEventInput): Promise<void> {
  try {
    const ip = input.ipAddress ?? extractIp(input.headers)
    const ua = input.userAgent ?? extractUserAgent(input.headers)
    await prisma.loginEvent.create({
      data: {
        userId: input.userId ?? null,
        // Whatever was typed, capped at the longest real email (254): the
        // sign-in form is public and this column is not a free text store.
        emailTried: input.emailTried.slice(0, MAX_EMAIL_TRIED),
        kind: input.kind,
        ipAddress: ip,
        userAgent: ua,
      },
    })
  } catch (err) {
    console.error("[login-audit] failed to record event", err)
  }
}

