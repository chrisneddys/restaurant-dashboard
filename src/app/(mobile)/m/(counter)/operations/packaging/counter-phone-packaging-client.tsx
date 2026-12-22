"use client"

import { SubNav } from "@/components/counter"
import { PHONE_VENDOR_TABS } from "@/lib/counter/nav"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { PackagingSections } from "@/lib/counter/adapters/packaging"
import { PackagingBody } from "@/app/dashboard/(counter)/operations/packaging/packaging-body"

/** Packaging on a phone: the same blocks the desk draws, from the same sections. */
export function CounterPhonePackagingClient({ sections }: { sections: SectionSources<PackagingSections> }) {
  return (
    <>
      <h2 className="mtitle">Packaging</h2>
      <SubNav items={PHONE_VENDOR_TABS} label="Vendors" />
      <PackagingBody sections={sections} />
    </>
  )
}
