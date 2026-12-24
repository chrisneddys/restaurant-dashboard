"use client"

import { Section, useCounterTransition, usePageChrome } from "@/components/counter"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { ChecklistsSections } from "@/lib/counter/adapters/checks"
import { ChecksHead } from "../checks-head"
import { Editor } from "./editor"
import { EditorSkeleton } from "./skeleton"

/**
 * Store checks — Checklists. One store and one check at a time: its tasks
 * (sections of one-line tasks; the picked task opens beside the list, or in
 * a sheet on a phone) and its hours, in English and Spanish. Every change
 * saves by itself a moment after the last edit.
 *
 * `keep`: this page is worked in. Each save revalidates and brings a new
 * promise; without `keep` the section would be a new boundary each time and
 * the editor, with the owner's typing, would be thrown away.
 */
export function ChecksChecklistsClient({ sections, phone = false }: { sections: SectionSources<ChecklistsSections>; phone?: boolean }) {
  usePageChrome({ leaf: "Checklists" })
  const { pending } = useCounterTransition()
  return (
    <>
      <ChecksHead sub="What crew see, and when" />
      <Section title="Checklists" data={sections.checklists} pending={pending} bare keep placeholder={<EditorSkeleton phone={phone} />}>
        {(d) => <Editor key={d.store.id} data={d} phone={phone} />}
      </Section>
    </>
  )
}
