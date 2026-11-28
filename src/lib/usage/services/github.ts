// GitHub's Actions API. Reference:
// https://docs.github.com/en/rest/actions/workflow-runs#list-workflow-runs-for-a-repository
// The repository is public, so Actions minutes are not billed; what is worth
// watching is how many runs there are. `total_count` answers that in one call.
import { dayStart, failed, monthStart, notConnected, num, readJson, safely, type ReadResult } from "./types"

export const readGithub = safely("github", async (): Promise<ReadResult> => {
  const token = process.env.GITHUB_TOKEN
  const repo = process.env.GITHUB_REPOSITORY
  if (!token || !repo || !/^[\w.-]+\/[\w.-]+$/.test(repo)) return notConnected("github")

  const now = new Date()
  const count = async (since: Date): Promise<number | null> => {
    const url = new URL(`https://api.github.com/repos/${repo}/actions/runs`)
    url.searchParams.set("created", `>=${since.toISOString().slice(0, 10)}`)
    url.searchParams.set("per_page", "1")
    const body = (await readJson(url.toString(), {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
    })) as { total_count?: unknown }
    return num(body.total_count)
  }
  const [today, month] = await Promise.all([count(dayStart(now)), count(monthStart(now))])
  if (today === null || month === null) return failed("github", "answer had no run count")
  return {
    service: "github",
    ok: true,
    readings: [
      { service: "github", metric: "runsToday", value: today },
      { service: "github", metric: "runs", value: month },
    ],
  }
})
