"use client"

import type { SectionSources } from "@/lib/counter/adapters/types"
import type { VendorSections } from "@/lib/counter/adapters/vendor"
import { VendorBody } from "@/app/dashboard/(counter)/operations/vendors/[vendor]/vendor-body"

/** One vendor on a phone: the same blocks the desk draws, from the same sections. */
export function CounterPhoneVendorClient({ title, sections }: { title: string; sections: SectionSources<VendorSections> }) {
  return (
    <>
      <h2 className="mtitle">{title}</h2>
      <VendorBody title={title} sections={sections} />
    </>
  )
}
