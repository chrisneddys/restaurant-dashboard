import { getServerSession } from "next-auth"
import { redirect } from "next/navigation"
import { authOptions, hasOwnerAccess } from "@/lib/auth"
import { readCounterParams } from "@/lib/counter/url-state"
import { getMenuProfitSectionPromises } from "@/lib/counter/adapters/menu-profit"
import { CounterPhoneMenuProfitClient } from "./counter-phone-menu-profit-client"
import { counterToday } from "@/lib/counter/today"

export const dynamic = "force-dynamic"

/**
 * Menu profit, on a phone — `P.menu.phone()`
 * (`docs/counter/counter-prototype.html:5507`).
 *
 * Calls `getMenuProfitSectionPromises`, the same function the desk page calls.
 * The two surfaces show different sections of it; neither derives a figure the
 * other does not have.
 *
 * Owner-gated like the desk page, and for the same reason: Revenue and Food
 * cost are the statement's own lines and the contribution column is money
 * throughout, so there is nothing for a reader without owner access. A
 * non-owner goes to the phone's Menu, as the desk page sends one to the
 * desk's. `loadMenuProfit` refuses a non-owner too, before any saved read;
 * that stays as the backstop, not the gate.
 */
export default async function MobileMenuProfitPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const session = await getServerSession(authOptions)
  if (!session) redirect("/login")
  if (!hasOwnerAccess(session.user.role)) redirect("/m/menu")

  const sp = await searchParams
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(sp)) {
    if (typeof value === "string") params.set(key, value)
  }

  const today = counterToday()
  const counterParams = readCounterParams(params, today)

  const sections = getMenuProfitSectionPromises({
    range: counterParams.range,
    storeId: counterParams.storeId,
    accountId: session.user.accountId,
  })

  return (
    <>
      <CounterPhoneMenuProfitClient
        params={params.toString()}
        today={today}
        sections={sections}
      />
      <span hidden data-perf-ready="/m/menu-profit" />
    </>
  )
}
