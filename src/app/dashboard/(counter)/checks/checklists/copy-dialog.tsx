"use client"

import { ModalDialog } from "@/components/counter/modal-dialog"
import { CopyBody, type CopyBodyProps } from "./copy-body"

/**
 * Copy to other stores. The editor loads this file the first time it
 * opens, so the page's first load does not carry it.
 */
export function CopyDialog(props: CopyBodyProps) {
  return (
    <ModalDialog className="ckl-dialog" aria-label={`Copy ${props.storeName}'s ${props.label} list`} onClose={props.onClose} onClick={props.onClose}>
      <div className="ckl-dialog__in" onClick={(e) => e.stopPropagation()}>
        <CopyBody {...props} />
      </div>
    </ModalDialog>
  )
}
