"use client"

import { useState } from "react"
import { Tabs } from "@/components/counter/ui"
import { nameOf, unitOf } from "@/components/count-flow/numbers"
import { COUNT_TEXT, type Lang } from "@/components/count-flow/text"
import type { SetupItem } from "@/lib/counter/adapters/count"
import { areaLabel } from "@/lib/counter/count-layers"
import { countBoxes, countPhoto, type CrewCountItem } from "@/lib/checks/count-view"
import { unitEs } from "@/lib/checks/count-words"
import { ItemPic } from "@/app/checks/[code]/inventory/unit-art"

const LANGS = [{ key: "en", label: "English" }, { key: "es", label: "Español" }]

/** The crew's screen for this item, small, in the words their phone uses. A picture of it: nothing here can be pressed. */
export function CrewSee({ item }: { item: SetupItem }) {
  const [lang, setLang] = useState<Lang>("en")
  const t = COUNT_TEXT[lang]
  const crew: CrewCountItem = {
    id: item.id, name: item.name, area: item.area, areaLabel: areaLabel(item.area), values: null,
    photo: countPhoto(item.rawName), boxes: countBoxes(item.layers),
  }
  const name = nameOf(crew, t)
  const labels = crew.boxes.map((b) => b.label)
  const noEs = lang === "es" ? [...(name.sub === null ? [item.name] : []), ...labels.filter((l) => unitEs(l, 2, labels) === null)] : []
  return (
    <>
      <div className="ini-lang"><Tabs label="Language" items={LANGS} active={lang} onSelect={(k) => setLang(k === "es" ? "es" : "en")} /></div>
      <div className="ini-phone inv-in" key={lang} lang={lang}>
        <div className="ini-phone__head"><ItemPic item={crew} big /><b>{name.main}</b></div>
        {crew.boxes.map((b, i) => (
          <div key={i} className="ini-phone__row"><span>{unitOf(crew, b.label, 2, t)}</span><b>{b.quarters ? <small>¼ ½ ¾</small> : null}0</b></div>
        ))}
        <div className="ini-phone__save">{t.save}</div>
      </div>
      {noEs.length > 0 ? <p className="mut ini-note" data-middle="">No Spanish yet for {noEs.join(", ")}, so they see the English.</p> : null}
    </>
  )
}
