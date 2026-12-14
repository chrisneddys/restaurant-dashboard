/**
 * Read-only GitHub access for Monitoring › Agents (the status note, the
 * board, a ticket's activity). Every read is cached for a minute by the fetch
 * cache, so every viewer in that minute shares one set of calls. Nothing here
 * writes to GitHub.
 */

const REPO = /^[\w.-]+\/[\w.-]+$/.test(process.env.GITHUB_REPOSITORY ?? "")
  ? process.env.GITHUB_REPOSITORY!
  : "chrisneddys/restaurant-dashboard"
export const AGENTS_REPO_URL = "https://github.com/chrisneddys/restaurant-dashboard"
const FRESH_SECONDS = 60

export async function github(path: string): Promise<unknown> {
  const token = process.env.GITHUB_TOKEN
  const res = await fetch(`https://api.github.com/repos/${REPO}${path}`, {
    headers: {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    next: { revalidate: FRESH_SECONDS },
    signal: AbortSignal.timeout(8000),
  })
  if (!res.ok) throw new Error(res.status === 403 || res.status === 429 ? "GitHub is limiting reads right now" : `GitHub answered ${res.status}`)
  return res.json()
}
