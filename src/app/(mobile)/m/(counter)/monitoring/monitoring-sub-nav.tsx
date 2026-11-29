"use client"

import { usePathname } from "next/navigation"
import { SubNav } from "@/components/counter"
import { PHONE_MONITORING_TABS } from "@/lib/counter/nav"

/**
 * The detail pages' bar, on every phone monitoring page except Monitoring
 * itself, which has its own five tabs and lists the detail pages at its foot.
 * Two tab rows stacked on one phone screen read as one confusing one.
 */
export function PhoneMonitoringSubNav() {
  const path = usePathname()
  if (path === "/m/monitoring") return null
  return <SubNav items={PHONE_MONITORING_TABS} label="Monitoring" />
}
