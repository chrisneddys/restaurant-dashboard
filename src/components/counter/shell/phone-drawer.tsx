"use client"

import type { ReactNode } from "react"
import { Drawer, DrawerBackdrop, DrawerContent, DrawerTitle } from "@ui-sdk/react/drawer"

/**
 * The phone's bottom sheet as a ui-sdk Drawer: it slides up from the bottom,
 * follows a finger dragging it down, and closes when let go low enough, like
 * a system sheet. Escape, a tap on the shade and the back gesture close it
 * too, and focus goes back to the button that opened it.
 *
 * Loaded by `PhoneSheet` with next/dynamic, so the drawer is not in any phone
 * page's first load. `keepMounted` keeps the sheet's children (a half-typed
 * search, a picked month) between opens, as the old always-mounted sheet did.
 */
export default function PhoneDrawer({
  open,
  onClose,
  title,
  id,
  lead,
  sub,
  aside,
  display = false,
  initialFocus,
  children,
}: {
  open: boolean
  onClose: () => void
  title: string
  id: string
  /** Beside the title: a picture. With `sub`, the title is drawn large, as a sheet's own heading. */
  lead?: ReactNode
  /** Under the title. */
  sub?: ReactNode
  /** At the right of the title's row: a control that belongs to the whole sheet (Log waste's store). */
  aside?: ReactNode
  /** The title in the display face, as a screen's own heading. */
  display?: boolean
  /** "content": focus the sheet itself on open, so no button shows a focus ring until the keyboard is used. */
  initialFocus?: "content"
  children: ReactNode
}) {
  return (
    <Drawer
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
    >
      <DrawerBackdrop className="pshade pshade--drawer" />
      <DrawerContent className="msheet msheet--drawer" id={id} keepMounted initialFocus={initialFocus}>
        <span className="msheet__grab" aria-hidden="true" />
        {lead || sub || aside ? (
          <div className="msheet__head">
            {lead}
            <div className="msheet__headtext">
              <DrawerTitle className={display ? "msheet__title msheet__title--display" : "msheet__title msheet__title--lg"}>{title}</DrawerTitle>
              {sub}
            </div>
            {aside ? <div className="msheet__aside">{aside}</div> : null}
          </div>
        ) : (
          <DrawerTitle className="msheet__title">{title}</DrawerTitle>
        )}
        <div className="msheet__body">{children}</div>
      </DrawerContent>
    </Drawer>
  )
}
