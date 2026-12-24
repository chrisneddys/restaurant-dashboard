import type { Metadata, Viewport } from "next"
import { APPLE_STARTUP_IMAGES } from "@/lib/apple-startup-images"
import { Suspense } from "react"
import { MTabs } from "@/components/counter"
import { WelcomeMarquee } from "@/components/dashboard/welcome-marquee"
import { consumePendingWelcome, extractFirstName } from "@/lib/welcome"
import { readSessionToken } from "@/lib/session-token"
import { hasOwnerAccess } from "@/lib/auth"
import { getUnreadCount } from "@/lib/counter/adapters/unread-chats"
import { PageViewTracker } from "@/components/telemetry/page-view-tracker"
import "@/styles/phone-frame.css"
import "@/styles/welcome-marquee.css"
import { BROWSER_CHROME_DARK, BROWSER_CHROME_LIGHT } from "@/lib/browser-chrome-colour"


export const metadata: Metadata = {
  title: "Chris Neddy's",
  applicationName: "Chris Neddy's",
  appleWebApp: {
    capable: true,
    title: "Chris Neddy's",
    statusBarStyle: "default",
    startupImage: APPLE_STARTUP_IMAGES,
  },
  manifest: "/manifest.webmanifest",
  icons: {
    icon: "/favicon.ico",
    apple: "/icons/apple-touch-icon-180.png",
  },
  formatDetection: {
    telephone: false,
  },
}

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  // See `@/lib/browser-chrome-colour` — a literal by necessity, named there.
  themeColor: [
    { media: "(prefers-color-scheme: dark)", color: BROWSER_CHROME_DARK },
    { media: "(prefers-color-scheme: light)", color: BROWSER_CHROME_LIGHT },
  ],
}


/**
 * The post-sign-in marquee, moved OFF the shell's critical path.
 *
 * `consumePendingWelcome` is an Upstash round trip — a `getdel` over HTTPS —
 * and awaiting it in the layout body meant every `/m` page held its first byte
 * until a cache in another region answered. Measured against a production
 * build, phone routes answered at ~31ms while the root layout above them was
 * ready in ~3ms; almost all of the difference was this one call, made on every
 * page view to decide something that is true at most once per sign-in.
 *
 * Inside a `<Suspense fallback={null}>` the shell flushes first and this
 * resolves into it. Nothing is lost by arriving a beat later: the marquee
 * animates in and collapses itself after ~2.5s, so it was never part of the
 * page's settled layout, and the `getdel` still runs exactly once per render.
 */
async function WelcomeGate({ userId, firstName }: { userId: string; firstName: string }) {
  return (await consumePendingWelcome(userId)) ? <WelcomeMarquee firstName={firstName} /> : null
}

export default async function MobileLayout({
  children,
}: {
  children: React.ReactNode
}) {
  // The cookie, not `getServerSession`: this layout wraps every phone page,
  // and a database read here held the whole response until the database
  // answered. Opened from the home screen after Neon had gone to sleep, that
  // was up to ten seconds of black screen. See `@/lib/session-token`.
  const token = await readSessionToken()
  const userId = token?.id ?? null
  const trackViews =
    userId != null &&
    (token?.role !== "DEVELOPER" ||
      // Local-only escape hatch; never honoured in production.
      (process.env.TRACK_DEVELOPER_PAGE_VIEWS === "1" &&
        process.env.NODE_ENV !== "production"))
  const firstName = extractFirstName(token?.name)
  // Not awaited: the bar draws first and the count drops in when it lands.
  const unread =
    token?.accountId && hasOwnerAccess(token.role) ? getUnreadCount({ accountId: token.accountId, userId: token.id }) : undefined

  return (
    <div>
      <PageViewTracker enabled={trackViews} />
      <div className="m-shell">
        <main className="m-shell__main">
          {userId != null && firstName != null ? (
            <Suspense fallback={null}>
              <WelcomeGate userId={userId} firstName={firstName} />
            </Suspense>
          ) : null}
          {children}
        </main>
        {/* No tab bar without a session. Every tab it draws goes somewhere
            that requires one, and `/m/login` now lives under this layout — a
            sign-in screen offering five links to pages you cannot open is a
            row of dead ends. The layout already reads the session for the
            welcome marquee, so this costs no query.

            The bar brings its OWN Counter token root (see `MTabs`) rather
            than being wrapped in one here: this file is the bare frame (it
            stopped loading the editorial sheets on 2026-11-17), and
            `tests/styles/token-parity.test.ts` requires that no file which can
            open a Counter root carries any of the old design.

            It is mounted HERE and not in `PhoneShell` because the bar belongs
            to EVERY `/m` route, and `PhoneShell` is mounted by the `(counter)`
            group alone — mounting it there would leave the handful of routes
            not yet rebuilt carrying the old bar, which is the split this
            replaces rather than a state to preserve. */}
        {token ? <MTabs unread={unread} /> : null}
      </div>
    </div>
  )
}
