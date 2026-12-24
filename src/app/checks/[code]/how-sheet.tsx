"use client"

import {
  Drawer,
  DrawerBackdrop,
  DrawerClose,
  DrawerContent,
  DrawerTitle,
} from "@ui-sdk/react/drawer"
import { Icon } from "./crew-bits"
import HowPhotos from "./how-photos"

/** The crew strings this sheet needs; the page's EN/ES table fits it as is. */
export type HowText = {
  howFor: (task: string) => string
  refPhoto: string
  photoOf: (k: number, n: number) => string
  prevPhoto: string
  nextPhoto: string
  howTick: string
  takePhoto: string
  close: string
}

/**
 * The how-to on a crew task, as a ui-sdk Drawer: a bottom sheet the crew can
 * drag down to close, with the owner's reference photos first, then the steps.
 *
 * Its own module so the page loads it with next/dynamic on the first tap of a
 * How button: the drawer and carousel are not in the checklist's first load.
 * The page keeps it mounted after that and drives `open`, so the sheet slides
 * out with its content still there.
 */
export default function HowSheet({
  t,
  open,
  onOpenChange,
  code,
  title,
  steps,
  photos,
  done,
  photoTask,
  onAct,
}: {
  t: HowText
  open: boolean
  onOpenChange: (open: boolean) => void
  code: string
  title: string
  steps: string[]
  photos: string[]
  done: boolean
  photoTask: boolean
  /** Not done yet: tick it, or open the camera on a photo task. */
  onAct: () => void
}) {
  return (
    <Drawer open={open} onOpenChange={(next) => onOpenChange(next)}>
      <DrawerBackdrop className="crw__dim" />
      <DrawerContent className="crw__sheet" aria-label={t.howFor(title)}>
        <div className="crw__grip" aria-hidden />
        <div className="crw__sheetbody">
          <DrawerTitle>{title}</DrawerTitle>
          {photos.length > 0 && (
            <HowPhotos
              code={code}
              photos={photos}
              label={t.refPhoto}
              photoOf={t.photoOf}
              prev={t.prevPhoto}
              next={t.nextPhoto}
            />
          )}
          {steps.length > 0 && (
            <ol className={`crw__howto${steps.length === 1 ? " one" : ""}`}>
              {steps.map((s, k) => (
                <li key={k}>{s}</li>
              ))}
            </ol>
          )}
        </div>
        <div className="crw__sheetacts">
          {!done && (
            <button type="button" className="crw__btn" onClick={onAct}>
              <Icon name={photoTask ? "camera" : "tick"} /> {photoTask ? t.takePhoto : t.howTick}
            </button>
          )}
          <DrawerClose className="crw__btn q">{t.close}</DrawerClose>
        </div>
      </DrawerContent>
    </Drawer>
  )
}
