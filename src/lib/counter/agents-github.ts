/**
 * Read-only GitHub access for Monitoring › Agents (the status note, the
 * board, a ticket's activity). Every read is cached for a minute by the fetch
 * cache, so every viewer in that minute shares one set of calls. Nothing here
 * writes to GitHub.
 */

const REPO = /^[\w.-]+\/[\w.-]+$/.test(process.env.GITHUB_REPOSITORY ?? "")
  ? process.env.GITHUB_REPOSITORY!
  : "chrisneddys/restaurant-dashboard"
export const AGENTS_REPO_URL = `https://github.com/${REPO}`
const FRESH_SECONDS = 60
/** Every cached GitHub read carries this, so an approval can show at once. */
export const AGENTS_GITHUB_TAG = "agents-github"

export async function github(path: string): Promise<unknown> {
  const token = process.env.GITHUB_TOKEN
  const res = await fetch(`https://api.github.com/repos/${REPO}${path}`, {
    headers: {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    next: { revalidate: FRESH_SECONDS, tags: [AGENTS_GITHUB_TAG] },
    signal: AbortSignal.timeout(8000),
  })
  if (!res.ok) throw new Error(res.status === 403 || res.status === 429 ? "GitHub is limiting reads right now" : `GitHub answered ${res.status}`)
  return res.json()
}

/** A read that must be the truth right now: the check before a write. */
export async function githubFresh(path: string): Promise<unknown> {
  const token = process.env.GITHUB_TOKEN
  const res = await fetch(`https://api.github.com/repos/${REPO}${path}`, {
    headers: {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    cache: "no-store",
    signal: AbortSignal.timeout(8000),
  })
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`)
  return res.json()
}

/**
 * The board's only writes: a label on, a label off, a comment. Each is made
 * by an action that has already checked who is asking and what the ticket
 * waits on. A key that can read but not write answers 403 or 404 here, and
 * that is said in words the owner can act on.
 */
export async function githubWrite(method: "POST" | "DELETE", path: string, body?: unknown): Promise<void> {
  const token = process.env.GITHUB_TOKEN
  if (!token) throw new Error("The dashboard has no GitHub key, so it can't record an approval.")
  const res = await fetch(`https://api.github.com/repos/${REPO}${path}`, {
    method,
    headers: {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      Authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store",
    signal: AbortSignal.timeout(8000),
  })
  if (res.ok) return
  if (res.status === 403 || res.status === 404 || res.status === 401) {
    throw new Error("The dashboard's GitHub key can read tickets but not change them. It needs write access to Issues and Pull requests.")
  }
  throw new Error(`GitHub answered ${res.status}`)
}
