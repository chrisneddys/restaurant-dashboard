"use client"

import { Section, useOnPhone, useSurfaceHref } from "@/components/counter"
import { IntentLink } from "@/components/counter/shell/intent-link"
import { Answer, BigNumber, BigNumbers, ButtonLink, ButtonRow } from "@/components/counter/ui"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { CheckTaskData, CheckTaskSections } from "@/lib/counter/adapters/check-task"
import { Capped, MoneyPage, OpenRow, OpenRows } from "@/app/dashboard/(counter)/money-ui"
import { Block, ReadRow, RecordHead } from "@/app/dashboard/(counter)/record-ui"

export function CheckTaskClient({ sections }: { sections: SectionSources<CheckTaskSections> }) {
  return (
    <MoneyPage>
      <Section bare title="This task" data={sections.task}>
        {(t) => <Task t={t} />}
      </Section>
    </MoneyPage>
  )
}

function Task({ t }: { t: CheckTaskData }) {
  const href = useSurfaceHref()
  const phone = useOnPhone()
  const unit = t.night ? "nights" : "mornings"
  const list = t.days.filter((d) => d.tone !== "off").reverse()
  return (
    <div className="lk-page">
      <RecordHead title={t.title} sub={`${t.store}, ${t.check} check${t.section ? `, ${t.section}` : ""}`} leaf="Task" />
      <Answer>{t.sentence}</Answer>
      <BigNumbers>
        <BigNumber label="Done" value={String(t.done)} sub={`of ${t.counted} ${unit}`} />
        <BigNumber label="Missed" value={String(t.missed)} />
        <BigNumber label="Usual time" value={t.usual} missing={t.usual === null ? "No tick times yet" : undefined} />
      </BigNumbers>
      <Block title={`Last ${t.days.length} ${unit}`} note={phone ? undefined : `tap a ${t.night ? "night" : "morning"} to open that check`}>
        <div className="lk-days">
          {t.days.map((d) => (
            <IntentLink key={d.day} className="lk-day" data-tone={d.tone} href={href(d.href)} aria-label={`${d.label}, ${d.word}`}>
              <span>{d.weekday}</span>
              <b>{d.date}</b>
              <em>{d.word}</em>
            </IntentLink>
          ))}
        </div>
      </Block>
      <div className="lk-two">
        <Block title={t.night ? "Night by night" : "Day by day"}>
          <Capped rows={list} cap={7} noun={unit}>
            {(shown) => (
              <OpenRows label="Each day">
                {shown.map((d) => (
                  <OpenRow key={d.day} title={d.label} sub={d.sub} end={d.tone === "ok" && d.photo ? "Photo" : d.word} bad={d.tone === "bad"} href={href(d.href)} />
                ))}
              </OpenRows>
            )}
          </Capped>
          <ButtonRow>
            <ButtonLink href={href(`/dashboard/checks/checklists?store=${encodeURIComponent(t.storeId)}`)}>Change this task or its how-to</ButtonLink>
          </ButtonRow>
        </Block>
        <Block title="Who does it" note={`${t.done} ${unit} done`}>
          {t.who.length === 0 ? (
            <p className="lk-note">Nobody has ticked it in these two weeks.</p>
          ) : (
            <Capped rows={t.who} cap={6} noun="people">
              {(shown) => (
                <OpenRows label="Who does it">
                  {shown.map((w) =>
                    w.href ? (
                      <OpenRow key={w.name} title={w.name} end={`${w.times} ${w.times === 1 ? "time" : "times"}`} href={href(w.href)} />
                    ) : (
                      <ReadRow key={w.name} title={w.name} end={`${w.times} ${w.times === 1 ? "time" : "times"}`} />
                    ),
                  )}
                </OpenRows>
              )}
            </Capped>
          )}
        </Block>
      </div>
    </div>
  )
}
