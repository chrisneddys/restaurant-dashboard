"use client"

import "@/styles/counter-inv-items.css"
import { Section } from "@/components/counter"
import type { SetupSections } from "@/lib/counter/adapters/count"
import type { SectionSources } from "@/lib/counter/adapters/types"
import { SayHost } from "../kit/bits"
import { BoardSkeleton } from "../kit/board"
import { InvHead } from "../kit/inv-head"
import { ItemsBoard } from "./items-board"

/**
 * Items & sizes: everything the crew enter, in the order they walk past it,
 * and how much each box holds. The one place a size is set; prices, orders and
 * what is missing all read it from here. One client for desk and phone.
 */
export function SetupClient({ sections, phone = false }: { sections: SectionSources<SetupSections>; phone?: boolean }) {
  return (
    <SayHost>
      <InvHead />
      <Section bare keep title="Items & sizes" data={sections.setup} placeholder={<BoardSkeleton phone={phone} rows={8} />}>
        {(d) => <ItemsBoard data={d} phone={phone} />}
      </Section>
    </SayHost>
  )
}
