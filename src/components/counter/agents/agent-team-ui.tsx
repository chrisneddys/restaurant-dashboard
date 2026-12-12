"use client"

import { useState } from "react"
import dynamic from "next/dynamic"
import { LoadingBlock } from "../surface/loading-block"
import { whenPacific } from "@/lib/counter/agent-team"
import type { AgentsBuilding, AgentsFeed, AgentsTeam, AgentsTimeline } from "@/lib/counter/adapters/agents"

/**
 * The Agents page's blocks, shared by desk and phone. The 3D building loads
 * with `next/dynamic`, so three.js is fetched only on this page.
 */
const Building = dynamic(() => import("./agent-building"), { ssr: false, loading: () => <LoadingBlock /> })

export function AgentBuildingBlock({ data }: { data: AgentsBuilding }) {
  return <Building data={data} />
}

const STATE_WORD = { running: "Working", idle: "Resting", failed: "Last run failed" } as const

export function AgentTeamList({ data }: { data: AgentsTeam }) {
  return (
    <ul className="ag-team">
      {data.agents.map((a) => {
        const max = Math.max(1, ...a.week)
        return (
          <li key={a.id} className="ag-agent" data-state={a.state}>
            <img src={a.img} alt="" width={48} height={64} className="ag-agent__img" />
            <div className="ag-agent__body">
              <div className="ag-agent__name">
                {a.name}
                <span className="ag-agent__state">{STATE_WORD[a.state]}</span>
              </div>
              <p className="ag-agent__now">{a.now}</p>
              <p className="ag-agent__when">
                Last: {a.last} · Next: {a.next}
              </p>
              <div className="ag-agent__week" aria-hidden="true">
                {a.week.map((w, i) => (
                  <i key={i} data-has={w > 0 ? "" : undefined} style={{ blockSize: `${w ? 20 + (80 * w) / max : 10}%` }} />
                ))}
              </div>
              <p className="ag-agent__weekline">{a.weekLine}</p>
            </div>
          </li>
        )
      })}
    </ul>
  )
}

const CAP = 8

export function AgentFeed({ data }: { data: AgentsFeed }) {
  const [all, setAll] = useState(false)
  if (!data.lines.length) return <p className="ag-empty">{data.empty}</p>
  const shown = all ? data.lines : data.lines.slice(0, CAP)
  return (
    <>
      <ul className="ag-feed">
        {shown.map((l, i) => (
          <li key={`${l.at}-${i}`} className="ag-feed__line" data-kind={l.kind}>
            {l.img ? <img src={l.img} alt="" width={30} height={40} /> : <span />}
            <div>
              <b>{l.agent}</b>{" "}
              {l.kind === "found" ? <span className="ag-feed__kind">Found</span> : l.kind === "fixed" ? <span className="ag-feed__kind">Fixed</span> : null}{" "}
              {l.issue ? (
                <a href={`${data.repo}/issues/${l.issue}`} target="_blank" rel="noreferrer">
                  {l.text}
                </a>
              ) : (
                l.text
              )}
              {l.urgent ? <span className="ag-feed__urgent"> · urgent</span> : null}
              {l.kind === "fixed" && l.pr ? (
                <>
                  {" "}
                  in{" "}
                  <a href={`${data.repo}/pull/${l.pr}`} target="_blank" rel="noreferrer">
                    batch #{l.pr}
                  </a>
                </>
              ) : null}
              <time dateTime={l.at}>{whenPacific(l.at)}</time>
            </div>
          </li>
        ))}
      </ul>
      {data.lines.length > CAP ? (
        <button type="button" className="ag-more" onClick={() => setAll((v) => !v)}>
          {all ? "Show fewer" : `Show all ${data.lines.length}`}
        </button>
      ) : null}
    </>
  )
}

export function AgentTimeline({ data }: { data: AgentsTimeline }) {
  const max = Math.max(2, ...data.days.map((d) => Math.max(d.found, d.fixed)))
  const quiet = data.days.every((d) => !d.found && !d.fixed)
  const label = (day: number) => new Date(day).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" })
  return (
    <div className="ag-tl">
      <div className="ag-tl__bars" role="img" aria-label={`Last 30 days: ${data.days.reduce((p, d) => p + d.found, 0)} found, ${data.days.reduce((p, d) => p + d.fixed, 0)} fixed, ${data.days.filter((d) => d.release).length} release days.`}>
        {data.days.map((d) => (
          <div key={d.day} className="ag-tl__day" data-release={d.release ? "" : undefined} title={`${label(d.day)}: ${d.found} found, ${d.fixed} fixed${d.release ? ", release" : ""}`}>
            <i className="ag-tl__found" style={{ blockSize: `${(d.found / max) * 100}%` }} />
            <i className="ag-tl__fixed" style={{ blockSize: `${(d.fixed / max) * 100}%` }} />
          </div>
        ))}
        {quiet ? <p className="ag-tl__quiet">Nothing found or fixed yet</p> : null}
      </div>
      <div className="ag-tl__axis">
        <span>{label(data.days[0].day)}</span>
        <span>{label(data.days[14].day)}</span>
        <span>Today</span>
      </div>
      <div className="ag-tl__key">
        <span data-k="found">Found</span>
        <span data-k="fixed">Fixed</span>
        <span data-k="release">Release went live</span>
      </div>
    </div>
  )
}
