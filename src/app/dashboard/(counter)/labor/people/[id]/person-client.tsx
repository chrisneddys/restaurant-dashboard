"use client"

import { Section, useSurfaceHref } from "@/components/counter"
import { Answer, BigNumber, BigNumbers, ButtonLink, ButtonRow, Status, Statuses } from "@/components/counter/ui"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { PersonData, PersonSections } from "@/lib/counter/adapters/person"
import { dayLabel } from "@/lib/checks/time"
import { newWriteUpHref, writeUpHref } from "@/lib/counter/links"
import { reasonLabel } from "@/lib/counter/write-ups"
import { Capped, MoneyPage, OpenRow, OpenRows } from "@/app/dashboard/(counter)/money-ui"
import { Block, RecordHead } from "@/app/dashboard/(counter)/record-ui"
import { StepEnd } from "../../write-ups/write-ups-client"

export function PersonClient({ sections }: { sections: SectionSources<PersonSections> }) {
  return (
    <MoneyPage>
      <Section bare title="This person" data={sections.person}>
        {(p) => <Person p={p} />}
      </Section>
    </MoneyPage>
  )
}

function Person({ p }: { p: PersonData }) {
  const href = useSurfaceHref()
  return (
    <div className="lk-page">
      <RecordHead title={p.name} sub={p.where} />
      <Answer>{p.sentence}</Answer>
      <BigNumbers>
        <BigNumber label="Scheduled this week" value={p.week?.hours ?? null} sub={p.week ? `${p.week.shifts} ${p.week.shifts === 1 ? "shift" : "shifts"}` : undefined} missing={p.week ? undefined : "Not linked to Harri"} />
        {p.missing === null ? null : <BigNumber label="Missing clock-outs, 2 weeks" value={String(p.missing)} />}
        <BigNumber label="Check tasks ticked, 2 weeks" value={String(p.tasks)} />
      </BigNumbers>
      <div className="lk-two">
        <Block title="Shifts" note="last two weeks and this one">
          {p.shifts.length === 0 ? (
            <p className="lk-note">No shifts on the schedule.</p>
          ) : (
            <Capped rows={p.shifts} cap={7} noun="shifts">
              {(shown) => (
                <OpenRows label="Shifts">
                  {shown.map((s) => (
                    <OpenRow key={s.key} title={s.title} sub={s.sub} end={s.end} bad={s.bad} href={href(s.href)} />
                  ))}
                </OpenRows>
              )}
            </Capped>
          )}
          <p className="lk-note">Hours are the published schedule. Harri doesn’t send hours worked for each person, or tell us when a clock-out is fixed.</p>
        </Block>
        <div className="lk-col">
          <Block title="Write-ups" note={p.writeUps.length > 0 ? String(p.writeUps.length) : undefined}>
            {p.writeUps.length === 0 ? (
              <p className="lk-note">None.</p>
            ) : (
              <Capped rows={p.writeUps} cap={5} noun="write-ups">
                {(shown) => (
                  <OpenRows label="Write-ups">
                    {shown.map((w) => (
                      <OpenRow key={w.id} title={reasonLabel(w.reason)} sub={`${dayLabel(w.day)}, ${w.store}`} end={<StepEnd row={w} />} href={href(writeUpHref(w.id))} />
                    ))}
                  </OpenRows>
                )}
              </Capped>
            )}
            {p.crewId ? (
              <ButtonRow>
                <ButtonLink href={href(newWriteUpHref({ person: p.crewId }))}>Write {p.first} up</ButtonLink>
              </ButtonRow>
            ) : null}
          </Block>
          <Block title={`Checks ${p.first} worked on`} note="last two weeks">
            {p.checks.length === 0 ? (
              <p className="lk-note">None.</p>
            ) : (
              <Capped rows={p.checks} cap={5} noun="checks">
                {(shown) => (
                  <OpenRows label="Checks">
                    {shown.map((c) => (
                      <OpenRow key={c.key} title={c.title} sub={c.sub} href={href(c.href)} />
                    ))}
                  </OpenRows>
                )}
              </Capped>
            )}
            <Statuses>
              {p.pins.map((c) => (
                <Status key={c.storeId} tone={c.state === "works" ? "good" : c.state === "off" ? "off" : "warn"} href={href(`/dashboard/checks/crew?store=${encodeURIComponent(c.storeId)}`)}>
                  {c.state === "works" ? `PIN works at ${c.store}` : c.state === "off" ? `Not active at ${c.store}` : `No PIN at ${c.store}`}
                </Status>
              ))}
            </Statuses>
          </Block>
        </div>
      </div>
    </div>
  )
}
