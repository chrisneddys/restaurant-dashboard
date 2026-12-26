"use client"

import { Btn, useSay } from "./bits"

/**
 * Hands over the address the crew take inventory at: a phone's own share
 * sheet, else the clipboard. It sends nothing itself and says only what
 * happened. Draws nothing for a store whose crew have no page.
 */
export function CrewLinkBtn({ store, go = false }: { store: { name: string; crewLink?: string | null }; go?: boolean }) {
  const say = useSay()
  const link = store.crewLink
  if (!link) return null
  const hand = async () => {
    try {
      if (window.matchMedia("(pointer: coarse)").matches && typeof navigator.share === "function") {
        await navigator.share({ title: `${store.name} inventory`, url: link })
        return
      }
      await navigator.clipboard.writeText(link)
      say(`Link copied. Paste it to ${store.name}\u2019s crew.`)
    } catch (err) {
      // Closing the share sheet is a choice, not a failure.
      if (err instanceof DOMException && err.name === "AbortError") return
      say(`Could not copy it. The link is ${link}`, { bad: true })
    }
  }
  return <Btn go={go} icon="copy" onClick={() => void hand()}>Copy the crew link</Btn>
}
