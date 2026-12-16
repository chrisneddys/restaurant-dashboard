"use client"

import { useEffect, useMemo, useState } from "react"
import { Tabs } from "@/components/counter/ui"
import { ModalDialog } from "@/components/counter/modal-dialog"
import { loadTicketActivity } from "@/lib/counter/actions/agent-board"
import { activityFromBoard, type ActivityLine, type Batch, type Robot, type Ticket } from "@/lib/counter/agent-board"
import { whenPacific } from "@/lib/counter/agent-team"
import type { AgentsBoard } from "@/lib/counter/adapters/agents"

/**
 * The dev team board: the open fix batch on top, then five columns of
 * tickets, and a ticket opens in a drawer. Read-only: nothing here writes to
 * GitHub, and nothing can be dragged. The owner says yes in the project chat.
 */

const SEV_WORD = { high: "High", medium: "Medium", low: "Low", idea: "Idea" } as const
const CAP = 8
const day = (t: string) => new Date(t).toLocaleDateString("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric" })
const SHIP_LINE = "To approve, tell Claude “ship the fixes” in the project chat."

function Face({ robot, you }: { robot?: Robot; you?: boolean }) {
  if (you) return <span className="agb-face agb-face--you" title="You">You</span>
  if (!robot) return null
  return <img className="agb-face" src={robot.img} alt="" title={robot.name} width={24} height={24} />
}

export function AgentBoard({ data }: { data: AgentsBoard }) {
  const [filter, setFilter] = useState("all")
  const [lit, setLit] = useState<number | null>(null)
  const [openN, setOpenN] = useState<number | null>(null)
  const [all, setAll] = useState<Record<string, boolean>>({})

  const robots = useMemo(() => {
    const seen = new Map<string, Robot>()
    for (const t of data.tickets) {
      seen.set(t.reporter.id, t.reporter)
      if (t.assignee) seen.set(t.assignee.id, t.assignee)
    }
    return [...seen.values()]
  }, [data.tickets])

  const shows = (t: Ticket) =>
    filter === "all" || (filter === "you" ? t.waitingOnYou : t.reporter.id === filter || t.assignee?.id === filter)

  const open = openN === null ? null : (data.tickets.find((t) => t.n === openN) ?? null)
  const openBatches = data.batches.filter((b) => b.open)

  return (
    <div className="agb">
      {openBatches.length ? (
        openBatches.map((b) => <BatchStrip key={b.n} batch={b} repo={data.repo} lit={lit === b.n} onLight={() => setLit((v) => (v === b.n ? null : b.n))} />)
      ) : (
        <p className="agb-nobatch">No fix batch is open. The Fixer starts one on its next run (Tue and Fri, 4:41 AM).</p>
      )}

      <Tabs
        label="Show tickets"
        active={filter}
        onSelect={setFilter}
        items={[
          { key: "all", label: "All tickets" },
          ...robots.map((r) => ({ key: r.id, label: r.name })),
          { key: "you", label: `Waiting on you${data.waitingOnYou ? ` (${data.waitingOnYou})` : ""}` },
        ]}
      />

      <div className="agb-cols">
        {data.columns.map((c) => {
          const ts = data.tickets.filter((t) => t.column === c.id && shows(t))
          const shown = all[c.id] ? ts : ts.slice(0, CAP)
          return (
            <section key={c.id} className="agb-col" data-col={c.id} aria-label={c.title}>
              <h3 className="agb-col__head">
                <i aria-hidden />
                {c.title}
                <b>{ts.length}</b>
              </h3>
              <p className="agb-col__sub">{c.sub}</p>
              {shown.map((t) => (
                <TicketCard key={t.n} t={t} lit={lit !== null && t.batch === lit} onOpen={() => setOpenN(t.n)} />
              ))}
              {!ts.length ? <p className="agb-col__empty">{filter === "all" ? c.empty : "No tickets here for this filter."}</p> : null}
              {ts.length > CAP ? (
                <button type="button" className="ag-more" onClick={() => setAll((v) => ({ ...v, [c.id]: !v[c.id] }))}>
                  {all[c.id] ? "Show fewer" : `Show all ${ts.length}`}
                </button>
              ) : null}
            </section>
          )
        })}
      </div>
      <p className="agb-fresh">{data.fresh}</p>

      {open ? (
        <TicketDrawer
          key={open.n}
          t={open}
          data={data}
          onClose={() => setOpenN(null)}
          onOpen={(n) => setOpenN(n)}
        />
      ) : null}
    </div>
  )
}

function BatchStrip({ batch: b, repo, lit, onLight }: { batch: Batch; repo: string; lit: boolean; onLight: () => void }) {
  return (
    <section className="agb-batch" data-lit={lit ? "" : undefined} aria-label={`Fix batch ${b.n}`}>
      <div className="agb-batch__what">
        <h3>
          Fix batch{" "}
          <a href={`${repo}/pull/${b.n}`} target="_blank" rel="noreferrer">
            PR #{b.n}
          </a>
        </h3>
        <p>
          Opened by the Fixer, {whenPacific(b.opened)}.{b.stats ? ` ${b.stats}.` : ""}
          {b.tickets.length ? ` Tickets ${b.tickets.map((n) => `#${n}`).join(" ")}.` : ""}
        </p>
        <button type="button" className="agb-batch__light" aria-pressed={lit} onClick={onLight}>
          {lit ? "Stop lighting up its tickets" : `Light up its ${b.tickets.length} ticket${b.tickets.length === 1 ? "" : "s"}`}
        </button>
      </div>
      <ul className="agb-batch__commits" aria-label="Commits">
        {b.commits.map((c) => (
          <li key={c.sha}>
            <a className="agb-sha" href={`${repo}/commit/${c.sha}`} target="_blank" rel="noreferrer" title={c.line}>
              {c.short}
            </a>
            <span>{c.line}</span>
          </li>
        ))}
        {!b.commits.length ? <li>No commits read yet.</li> : null}
      </ul>
      <div className="agb-batch__checks">
        <span className="agb-pill" data-tone={b.checksTone}>{b.checksWord}</span>
        <span className="agb-pill" data-tone={b.mergeTone}>{b.mergeWord}</span>
        {b.draft ? <span className="agb-pill" data-tone="warn">Still a draft</span> : null}
        {b.readyToShip ? <span className="agb-pill" data-tone="you">Waiting for your yes to ship</span> : null}
        {b.readyToShip ? <p className="agb-batch__how">{SHIP_LINE}</p> : null}
      </div>
    </section>
  )
}

function TicketCard({ t, lit, onOpen }: { t: Ticket; lit: boolean; onOpen: () => void }) {
  const done = t.subtasks.filter((s) => s.done).length
  return (
    <button type="button" className="agb-tk" data-lit={lit ? "" : undefined} onClick={onOpen}>
      <span className="agb-tk__top">
        <span className="agb-tk__n">#{t.n}</span>
        {t.severity ? (
          <span className="agb-sev" data-sev={t.severity}>
            <i aria-hidden />
            {SEV_WORD[t.severity]}
          </span>
        ) : null}
        <span className="agb-tk__day">{day(t.closed ?? t.opened)}</span>
      </span>
      <span className="agb-tk__title">{t.title}</span>
      <span className="agb-tk__meta">
        {t.labels.slice(0, 3).map((l) => (
          <span key={l} className="agb-lab">{l}</span>
        ))}
        {t.batch ? <span className="agb-link">{t.partial ? "Part on " : ""}PR #{t.batch}</span> : null}
        {t.related.slice(0, 2).map((r) => (
          <span key={r} className="agb-link agb-link--rel">Related #{r}</span>
        ))}
        <span className="agb-tk__who">
          <Face robot={t.reporter} />
          {t.assignee && t.assignee.id !== t.reporter.id ? <Face robot={t.assignee} /> : null}
          {t.column === "blocked" ? <Face you /> : null}
        </span>
      </span>
      {t.subtasks.length ? (
        <span className="agb-prog" title={`${done} of ${t.subtasks.length} sub-tasks done`}>
          <i style={{ inlineSize: `${(done / t.subtasks.length) * 100}%` }} />
        </span>
      ) : null}
    </button>
  )
}

function TicketDrawer({ t, data, onClose, onOpen }: { t: Ticket; data: AgentsBoard; onClose: () => void; onOpen: (n: number) => void }) {
  const batch = t.batch ? (data.batches.find((b) => b.n === t.batch) ?? null) : null
  const col = data.columns.find((c) => c.id === t.column)
  const [act, setAct] = useState<{ lines: ActivityLine[]; note: string | null } | null>(null)

  useEffect(() => {
    let live = true
    loadTicketActivity(t.n, { opened: t.opened, reporter: t.reporter }).then(
      (r) => {
        if (!live) return
        setAct(r.ok ? { lines: r.lines, note: null } : { lines: activityFromBoard(t, batch), note: `${r.error} This is what the board knows.` })
      },
      () => live && setAct({ lines: activityFromBoard(t, batch), note: "GitHub did not answer. This is what the board knows." }),
    )
    return () => {
      live = false
    }
    // One read per opened ticket: the drawer is keyed by ticket number.
  }, [t, batch])

  const commits = batch ? batch.commits.filter((c) => t.commits.includes(c.short)) : []

  return (
    <ModalDialog className="agb-scrim" aria-labelledby="agb-drawer-title" onClose={onClose} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="agb-drawer">
        <button type="button" className="agb-drawer__x" onClick={onClose}>
          Close
        </button>
        <span className="agb-tk__n">#{t.n}</span>
        <h3 id="agb-drawer-title">{t.title}</h3>
        <dl className="agb-fields">
          <dt>Status</dt>
          <dd>
            <span className="agb-sev" data-col={t.column}>
              <i aria-hidden />
              {col?.title}
            </span>
          </dd>
          <dt>Severity</dt>
          <dd>
            {t.severity ? (
              <span className="agb-sev" data-sev={t.severity}>
                <i aria-hidden />
                {SEV_WORD[t.severity]}
              </span>
            ) : (
              "Not set"
            )}
          </dd>
          <dt>Found by</dt>
          <dd>
            <Face robot={t.reporter} />
            {t.reporter.name}, {whenPacific(t.opened)}
          </dd>
          <dt>Assigned to</dt>
          <dd>
            {t.assignee ? (
              <>
                <Face robot={t.assignee} />
                {t.assignee.name}
                {t.column === "blocked" ? ", and you for a decision" : ""}
              </>
            ) : t.column === "blocked" ? (
              <>
                <Face you />
                You, for a decision
              </>
            ) : (
              "Nobody yet"
            )}
          </dd>
          {t.labels.length ? (
            <>
              <dt>Labels</dt>
              <dd>
                {t.labels.map((l) => (
                  <span key={l} className="agb-lab">{l}</span>
                ))}
              </dd>
            </>
          ) : null}
          {t.closed ? (
            <>
              <dt>Closed</dt>
              <dd>{whenPacific(t.closed)}</dd>
            </>
          ) : null}
        </dl>

        <h4>What is wrong</h4>
        {t.what.length ? t.what.map((p, i) => <p key={i}>{p}</p>) : <p>The ticket has no description.</p>}

        {t.subtasks.length ? (
          <>
            <h4>Sub-tasks</h4>
            <ul className="agb-subs">
              {t.subtasks.map((s, i) => (
                <li key={i} data-done={s.done ? "" : undefined}>
                  <span className="agb-box" aria-label={s.done ? "Done" : "Not done"}>{s.done ? "✓" : ""}</span>
                  <span>{s.text}</span>
                </li>
              ))}
            </ul>
          </>
        ) : null}

        {batch ? (
          <>
            <h4>Linked fix</h4>
            <div className="agb-fix">
              <div>
                <a href={`${data.repo}/pull/${batch.n}`} target="_blank" rel="noreferrer">
                  PR #{batch.n}, {t.partial ? "fixes part of it" : "fix batch"}
                </a>
                <span className="agb-pill" data-tone={batch.checksTone}>{batch.checksWord}</span>
                {!batch.open ? <span className="agb-pill" data-tone={batch.merged ? "good" : "warn"}>{batch.merged ? "Merged" : "Closed"}</span> : null}
              </div>
              {commits.map((c) => (
                <div key={c.sha}>
                  <a className="agb-sha" href={`${data.repo}/commit/${c.sha}`} target="_blank" rel="noreferrer">
                    {c.short}
                  </a>
                  <span>{c.line}</span>
                </div>
              ))}
              {batch.open && !commits.length && batch.commits.length ? <div>Its commits do not name this ticket; see the batch above.</div> : null}
            </div>
          </>
        ) : null}

        {t.related.length ? (
          <>
            <h4>Linked tickets</h4>
            <ul className="agb-rel">
              {t.related.map((n) => {
                const o = data.tickets.find((x) => x.n === n)
                return (
                  <li key={n}>
                    {o ? (
                      <button type="button" className="agb-rel__go" onClick={() => onOpen(n)}>
                        #{n}
                      </button>
                    ) : (
                      <a href={`${data.repo}/issues/${n}`} target="_blank" rel="noreferrer">
                        #{n}
                      </a>
                    )}{" "}
                    {o?.title ?? "on GitHub"}
                  </li>
                )
              })}
            </ul>
          </>
        ) : null}

        <h4>Activity</h4>
        {act ? (
          <>
            <ul className="agb-log">
              {act.lines.map((l, i) => (
                <li key={i}>
                  <time dateTime={l.at}>{whenPacific(l.at)}</time>
                  {l.who ? `${l.who}: ` : ""}
                  {l.text}
                </li>
              ))}
            </ul>
            {act.note ? <p className="agb-note">{act.note}</p> : null}
          </>
        ) : (
          <p className="agb-note">Reading the ticket’s history from GitHub…</p>
        )}

        {t.column === "blocked" ? (
          <>
            <h4>Your decision</h4>
            <p>To approve, tell Claude “yes to #{t.n}” in the project chat.</p>
          </>
        ) : t.column === "ready" ? (
          <>
            <h4>Your decision</h4>
            <p>{SHIP_LINE}</p>
          </>
        ) : null}

        <p className="agb-note">
          <a href={`${data.repo}/issues/${t.n}`} target="_blank" rel="noreferrer">
            Open #{t.n} on GitHub
          </a>
        </p>
      </div>
    </ModalDialog>
  )
}
