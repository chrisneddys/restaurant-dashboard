"use client"

import { type ComponentProps } from "react"
import { useAsk } from "@/lib/counter/use-ask"
import { AskSurface } from "./ask-surface"

/**
 * The ask bar's panel and its model wiring, in one component so `AppShell` can
 * load both on demand: `useAsk` brings in the AI SDK, and a hook cannot be
 * imported lazily. The chunk starts loading as soon as this mounts; a press
 * before it lands is kept (`ask-wanted.ts`).
 *
 * Mounted in the LAYOUT, so the conversation outlives moving between pages.
 */
export function AskMount(props: Omit<ComponentProps<typeof AskSurface>, "engine">) {
  return <AskSurface {...props} engine={useAsk()} />
}
