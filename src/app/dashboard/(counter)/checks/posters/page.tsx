import { getServerSession } from "next-auth"
import { redirect } from "next/navigation"
import { authOptions, hasOwnerAccess } from "@/lib/auth"
import { getChecksLinksSectionPromises } from "@/lib/counter/adapters/checks-links"
import { ChecksPostersClient } from "./checks-posters-client"

export const dynamic = "force-dynamic"

/** Store checks — Links & email: each store’s poster and link, who gets the check emails, and how long photos stay. */
export default async function Page() {
  const session = await getServerSession(authOptions)
  if (!session) redirect("/login")
  // Photos and PINs are for owners only.
  if (!hasOwnerAccess(session.user.role)) redirect("/dashboard/forbidden")

  const sections = getChecksLinksSectionPromises({ accountId: session.user.accountId, now: new Date() })

  return (
    <>
      <ChecksPostersClient sections={sections} />
      <span hidden data-perf-ready="/dashboard/checks/posters" />
    </>
  )
}
