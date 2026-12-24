"use client"

import type { ReactNode } from "react"
import { PageHead, SubNav, useSurfaceHref } from "@/components/counter"
import { CHECKS_TABS } from "@/lib/counter/nav"

/** The page head every Store checks tab opens with. */
export function ChecksHead({ sub, children }: { sub?: string; children?: ReactNode }) {
  const href = useSurfaceHref()
  return (
    <PageHead title="Store checks" sub={sub}>
      <SubNav items={CHECKS_TABS.map((t) => ({ ...t, href: href(t.href) }))} label="Store checks" />
      {children}
    </PageHead>
  )
}
