"use client"

import dynamic from "next/dynamic"
import { ModalDialog } from "@/components/counter/modal-dialog"
import { LoadingBlock } from "@/components/counter/surface/loading-block"
import type { CopyBodyProps } from "./copy-body"

export const loadCopyBody = () => import("./copy-body")
const CopyBody = dynamic(() => loadCopyBody().then((m) => m.CopyBody), { loading: () => <LoadingBlock /> })

/**
 * Copy to other stores. The frame is here (the browser's own modal dialog);
 * what is in it loads the first time it opens, so the page's first load
 * does not carry it.
 */
export function CopyDialog({ open, ...props }: CopyBodyProps & { open: boolean }) {
  if (!open) return null
  return (
    <ModalDialog className="ckl-dialog" aria-label={`Copy ${props.storeName}'s ${props.label} list`} onClose={props.onClose} onClick={props.onClose}>
      <div className="ckl-dialog__in" onClick={(e) => e.stopPropagation()}>
        <CopyBody {...props} />
      </div>
    </ModalDialog>
  )
}
