"use client"

import { SubNav } from "@/components/counter"
import { PHONE_VENDOR_TABS } from "@/lib/counter/nav"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { VendorsSections } from "@/lib/counter/adapters/vendors"
import { VendorsBody } from "@/app/dashboard/(counter)/operations/vendors/vendors-body"

/** Vendors on a phone: the same blocks the desk draws, from the same sections. */
export function CounterPhoneVendorsClient({ sections }: { sections: SectionSources<VendorsSections> }) {
  return (
    <>
      <h2 className="mtitle">Vendors</h2>
      <SubNav items={PHONE_VENDOR_TABS} label="Vendors" />
      <VendorsBody sections={sections} />
    </>
  )
}
