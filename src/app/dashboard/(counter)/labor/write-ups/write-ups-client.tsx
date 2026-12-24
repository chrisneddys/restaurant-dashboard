"use client"

import { useDeferredValue, useMemo, useState } from "react"
import { Section, useOnPhone, useSurfaceHref } from "@/components/counter"
import { Answer, BarRows, BigNumber, BigNumbers, ButtonLink, ButtonRow } from "@/components/counter/ui"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { WriteUpsData, WriteUpsSections } from "@/lib/counter/adapters/write-ups"
import { dayLabel } from "@/lib/checks/time"
import { newWriteUpHref, writeUpHref } from "@/lib/counter/links"
import { reasonLabel, stepShort, WRITE_UP_DAYS, WRITE_UP_REASONS, WRITE_UP_STEPS, type WriteUpRow } from "@/lib/counter/write-ups"
import { Capped, MoneyPage, OpenRow, OpenRows } from "@/app/dashboard/(counter)/money-ui"
import { Block, Chip, RecordHead } from "@/app/dashboard/(counter)/record-ui"

/** Write-ups. The figures look back 90 days; the list and its search hold every write-up ever. */
export function WriteUpsClient({ sections }: { sections: SectionSources<WriteUpsSections> }) {
  const href = useSurfaceHref()
  const phone = useOnPhone()
  const write = (
    <ButtonLink href={href(newWriteUpHref())} variant="primary" warm>
      Write someone up
    </ButtonLink>
  )
  return (
    <MoneyPage>
      <RecordHead title="Write-ups" sub={`Last ${WRITE_UP_DAYS} days. Only owners can see this`}>
        {write}
      </RecordHead>
      <Section bare title="Write-ups" data={sections.list}>
        {(d) => (
          <div className="lk-page">
            <Answer>{d.summary.sentence}</Answer>
            {phone ? <ButtonRow>{write}</ButtonRow> : null}
            {d.rows.length > 0 ? <Body d={d} /> : null}
          </div>
        )}
      </Section>
    </MoneyPage>
  )
}

function Body({ d }: { d: WriteUpsData }) {
  const href = useSurfaceHref()
  const { summary: s } = d
  const most = Math.max(1, ...s.reasons.map((r) => r.value))
  return (
    <>
      <BigNumbers>
        <BigNumber label={d.store ? `Write-ups at ${d.store}` : "Write-ups"} value={String(s.count)} sub={`${s.before} the ${WRITE_UP_DAYS} days before`} />
        <BigNumber label="People" value={String(s.people)} />
        <BigNumber label="Not signed yet" value={String(s.unsigned)} />
      </BigNumbers>
      <div className="lk-two">
        <Finder rows={d.rows} />
        <div className="lk-col">
          {s.reasons.length > 0 ? (
            <Block title="What for" note={`last ${WRITE_UP_DAYS} days`}>
              <BarRows rows={s.reasons.map((r) => ({ key: r.key, title: r.title, value: String(r.value), fill: (r.value / most) * 100 }))} />
            </Block>
          ) : null}
          {s.repeat.length > 0 ? (
            <Block title="More than once" note={`${s.repeat.length} ${s.repeat.length === 1 ? "person" : "people"}`}>
              <Capped rows={s.repeat} cap={5} noun="people">
                {(shown) => (
                  <OpenRows label="More than once">
                    {shown.map((p) => (
                      <OpenRow key={p.personKey} lead={p.times} title={p.person} sub={p.sub} href={href(writeUpHref(p.latestId))} />
                    ))}
                  </OpenRows>
                )}
              </Capped>
            </Block>
          ) : null}
        </div>
      </div>
    </>
  )
}

function Finder({ rows }: { rows: WriteUpRow[] }) {
  const href = useSurfaceHref()
  const [text, setText] = useState("")
  const [unsigned, setUnsigned] = useState(false)
  const [reason, setReason] = useState("")
  const [step, setStep] = useState("")
  const query = useDeferredValue(text).trim().toLowerCase()
  const shown = useMemo(
    () =>
      rows.filter(
        (r) =>
          (!unsigned || !r.signed) &&
          (!reason || r.reason === reason) &&
          (!step || r.step === step) &&
          (!query || `${r.person} ${reasonLabel(r.reason)} ${r.what} ${r.store}`.toLowerCase().includes(query)),
      ),
    [rows, unsigned, reason, step, query],
  )
  const open = rows.filter((r) => !r.signed).length
  const narrowed = unsigned || Boolean(reason || step || query)
  const clear = () => {
    setText("")
    setUnsigned(false)
    setReason("")
    setStep("")
  }
  return (
    <Block title="Who, when and for what" note="newest first">
      <input className="lk-input" type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Find a person or a reason" aria-label="Find a person or a reason" />
      <div className="lk-chips">
        <Chip on={!narrowed} onClick={clear}>
          All {rows.length}
        </Chip>
        <Chip on={unsigned} onClick={() => setUnsigned((v) => !v)}>
          Not signed {open}
        </Chip>
        <Pick label="Any reason" value={reason} onPick={setReason} options={WRITE_UP_REASONS} />
        <Pick label="Any step" value={step} onPick={setStep} options={WRITE_UP_STEPS} />
      </div>
      {shown.length === 0 ? (
        <p className="lk-note" role="status">
          No write-up matches that.
        </p>
      ) : (
        <Capped rows={shown} noun="write-ups">
          {(list) => (
            <OpenRows label="Write-ups">
              {list.map((r) => (
                <OpenRow
                  key={r.id}
                  title={r.person}
                  sub={
                    <>
                      <span className="lk-why">{reasonLabel(r.reason)}</span>
                      {r.store}, {dayLabel(r.day)}
                    </>
                  }
                  end={<StepEnd row={r} />}
                  href={href(writeUpHref(r.id))}
                />
              ))}
            </OpenRows>
          )}
        </Capped>
      )}
    </Block>
  )
}

export function StepEnd({ row }: { row: Pick<WriteUpRow, "step" | "signed"> }) {
  return (
    <span className="lk-step">
      <b>{stepShort(row.step)}</b>
      <small className={row.signed ? undefined : "is-bad"}>{row.signed ? "Signed" : "Not signed"}</small>
    </span>
  )
}

/** A filter with several answers, drawn as a chip: the phone's own list opens on a tap. */
function Pick({ label, value, onPick, options }: { label: string; value: string; onPick: (v: string) => void; options: readonly { id: string; label: string }[] }) {
  return (
    <select className="tog" aria-label={label} data-on={value !== "" || undefined} value={value} onChange={(e) => onPick(e.target.value)}>
      <option value="">{label}</option>
      {options.map((o) => (
        <option key={o.id} value={o.id}>
          {o.label}
        </option>
      ))}
    </select>
  )
}
