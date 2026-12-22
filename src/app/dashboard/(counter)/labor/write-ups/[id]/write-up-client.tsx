"use client"

import dynamic from "next/dynamic"
import { useState } from "react"
import { useRouter } from "next/navigation"
import { LoadingBlock, Section, useSurfaceHref } from "@/components/counter"
import { Answer, Button, ButtonLink, ButtonRow, useAct } from "@/components/counter/ui"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { WriteUpRecordData, WriteUpRecordSections } from "@/lib/counter/adapters/write-ups"
import { deleteWriteUp, signWriteUp } from "@/lib/counter/actions/write-ups"
import { dayLabel } from "@/lib/checks/time"
import { newWriteUpHref, WRITE_UPS_HREF, writeUpHref } from "@/lib/counter/links"
import { reasonLabel, SIGNATURE_BOX, stepLabel } from "@/lib/counter/write-ups"
import { Capped, Facts, MoneyPage, OpenRow, OpenRows } from "@/app/dashboard/(counter)/money-ui"
import { Block, ReadRow, RecordHead } from "@/app/dashboard/(counter)/record-ui"
import { StepEnd } from "../write-ups-client"

/** Drawn only when someone signs, so its code is fetched then. */
const SignaturePad = dynamic(() => import("./signature-pad").then((m) => m.SignaturePad), { ssr: false, loading: () => <LoadingBlock /> })

export function WriteUpClient({ sections, openPad }: { sections: SectionSources<WriteUpRecordSections>; openPad: boolean }) {
  return (
    <MoneyPage>
      <Section bare title="Write-up" data={sections.record}>
        {(w) => <Record w={w} openPad={openPad} />}
      </Section>
    </MoneyPage>
  )
}

function Record({ w, openPad }: { w: WriteUpRecordData; openPad: boolean }) {
  const href = useSurfaceHref()
  const router = useRouter()
  const { act, stateOf, error } = useAct()
  const [signing, setSigning] = useState(openPad && w.signedAt === null)
  const [sure, setSure] = useState(false)
  const signed = w.signedAt !== null
  const remove = () =>
    act("delete", async () => {
      const res = await deleteWriteUp(w.id)
      if (res.ok) router.replace(href(WRITE_UPS_HREF))
      return res
    })
  const others = w.record.filter((r) => r.id !== w.id)
  return (
    <div className="lk-page lk-print">
      <RecordHead title={w.person} sub={`${stepLabel(w.step)}, ${w.store}, ${w.dayText}`} leaf={w.person}>
        <Button onClick={() => window.print()}>Print or save as PDF</Button>
      </RecordHead>
      <Answer>{w.sentence}</Answer>
      <div className="lk-two">
        <Block title="What happened">
          <p className="lk-quote">{w.details}</p>
          <p className="lk-meta">
            Written by {w.reportedBy}, {w.writtenAt}
          </p>
          {w.photoUrl ? <img className="lk-photo" src={w.photoUrl} alt="The photo on this write-up" loading="lazy" decoding="async" /> : null}
          <Facts
            rows={[
              { key: "r", label: "Reason", value: reasonLabel(w.reason) },
              { key: "s", label: "Step", value: stepLabel(w.step) },
              { key: "n", label: "If it happens again", value: w.next ?? "Already final" },
              { key: "d", label: `${w.first} signed`, value: w.signedAt ?? "Not yet", bad: !signed },
            ]}
          />
          {w.signature ? (
            <svg className="lk-sign" viewBox={`0 0 ${SIGNATURE_BOX.width} ${SIGNATURE_BOX.height}`} role="img" aria-label={`${w.person}’s signature`}>
              <path d={w.signature} />
            </svg>
          ) : null}
          <ButtonRow>
            {signed ? null : (
              <Button variant="primary" onClick={() => setSigning(true)}>
                Get {w.first}’s signature
              </Button>
            )}
            {signed ? null : <ButtonLink href={href(newWriteUpHref({ edit: w.id }))}>Change it</ButtonLink>}
            <Button onClick={() => window.print()}>Print</Button>
            {sure ? (
              <>
                <Button state={stateOf("delete")} onClick={remove}>
                  Yes, delete it
                </Button>
                <Button variant="quiet" onClick={() => setSure(false)}>
                  Keep it
                </Button>
              </>
            ) : (
              <Button variant="quiet" onClick={() => setSure(true)}>
                Delete
              </Button>
            )}
          </ButtonRow>
          {sure ? <p className="lk-note lk-noprint" role="status">Deleting can’t be undone.</p> : null}
          {error ? <p className="lk-err" role="alert">{error === "network" ? "No connection, so it wasn't deleted. Try again." : error}</p> : null}
        </Block>
        <div className="lk-col lk-noprint">
          <Block title="Around it">
            <OpenRows label="Around it">
              {w.attachments.map((a) => (
                <OpenRow key={a.id} title={a.label} sub={a.sub} href={href(a.href)} />
              ))}
              <OpenRow title={`${w.store} that day`} sub="Sales, labor, checks and reviews" href={href(w.dayHref)} />
              {w.personHref ? <OpenRow title={`${w.first}’s page`} sub="Shifts, checks and every write-up" href={href(w.personHref)} /> : null}
            </OpenRows>
          </Block>
          <Block title={`${w.first}’s write-ups`} note={String(w.record.length)}>
            {others.length === 0 ? (
              <p className="lk-note">This is the only one.</p>
            ) : (
              <Capped rows={w.record} cap={5} noun="write-ups">
                {(shown) => (
                  <OpenRows label="Their record">
                    {shown.map((r) =>
                      r.id === w.id ? (
                        <ReadRow key={r.id} title={reasonLabel(r.reason)} sub={`${dayLabel(r.day)}. This one`} end={<StepEnd row={r} />} />
                      ) : (
                        <OpenRow key={r.id} title={reasonLabel(r.reason)} sub={`${dayLabel(r.day)}, ${r.store}`} end={<StepEnd row={r} />} href={href(writeUpHref(r.id))} />
                      ),
                    )}
                  </OpenRows>
                )}
              </Capped>
            )}
          </Block>
        </div>
      </div>
      {signing ? (
        <SignaturePad
          name={w.person}
          step={stepLabel(w.step)}
          onClose={() => {
            setSigning(false)
            router.refresh()
          }}
          onSign={(path) => signWriteUp({ id: w.id, version: w.version, path })}
          onSigned={() => {
            setSigning(false)
            router.refresh()
          }}
        />
      ) : null}
    </div>
  )
}
