"use client"

import "@/styles/counter-checklists.css"

import { Section, useCounterTransition, usePageChrome } from "@/components/counter"
import { useOnPhone } from "@/components/counter/shell/use-surface"
import type { ChecklistsSections } from "@/lib/counter/adapters/checks-checklists"
import type { SectionSources } from "@/lib/counter/adapters/types"
import { ChecksHead } from "../checks-head"
import { Editor } from "./editor"
import { EditorSkeleton } from "./skeleton"

/**
 * Store checks — Checklists: every store's Night and Morning list, the picked
 * one open to change. Every change saves by itself a moment after the last edit.
 *
 * `keep`: this page is worked in. Each save revalidates and brings a new
 * promise; without `keep` the section would be a new boundary each time and
 * the editor, with the owner's typing, would be thrown away.
 */
export function ChecksChecklistsClient({ sections }: { sections: SectionSources<ChecklistsSections> }) {
  usePageChrome({ leaf: "Checklists" })
  const { pending } = useCounterTransition()
  const phone = useOnPhone()
  return (
    <>
      <ChecksHead sub="" />
      <Section title="Checklists" data={sections.checklists} pending={pending} bare keep placeholder={<EditorSkeleton phone={phone} />}>
        {(d) => <Editor data={d} phone={phone} />}
      </Section>
    </>
  )
}
