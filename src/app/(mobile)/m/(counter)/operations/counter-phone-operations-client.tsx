"use client"

import type { SectionSources } from "@/lib/counter/adapters/types"
import type { OperationsSections } from "@/lib/counter/adapters/operations"
import { OperationsBody } from "@/app/dashboard/(counter)/operations/operations-body"

/** Operations on a phone: the same blocks the desk draws, from the same sections. */
export function CounterPhoneOperationsClient({ sections }: { sections: SectionSources<OperationsSections> }) {
  return (
    <>
      <h2 className="mtitle">Operations</h2>
      <OperationsBody sections={sections} />
    </>
  )
}
