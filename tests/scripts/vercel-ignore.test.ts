import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

/**
 * scripts/vercel-ignore.sh decides whether Vercel builds a release. A wrong
 * "skip" leaves production on old code with nothing red anywhere, so the rule
 * is pinned here: it skips only when every changed file is outside what the
 * site is built from, and builds whenever it cannot tell.
 */

const SCRIPT = join(process.cwd(), "scripts", "vercel-ignore.sh")
let repo = ""

function git(...args: string[]): string {
  return execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim()
}
function commit(files: Record<string, string>): string {
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true })
    writeFileSync(join(repo, path), body)
  }
  git("add", "-A")
  git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "c")
  return git("rev-parse", "HEAD")
}
/** 0 = Vercel skips the build, 1 = it builds. */
function decide(previous: string | undefined): number {
  const env: NodeJS.ProcessEnv = { ...process.env }
  delete env.VERCEL_GIT_PREVIOUS_SHA
  if (previous !== undefined) env.VERCEL_GIT_PREVIOUS_SHA = previous
  return spawnSync("bash", [SCRIPT], { cwd: repo, env, encoding: "utf8" }).status ?? -1
}

let base = ""
beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), "vercel-ignore-"))
  git("init", "-q")
  base = commit({ "src/app/page.tsx": "a", "README.md": "a", "package.json": "{}" })
})
afterAll(() => rmSync(repo, { recursive: true, force: true }))

describe("whether a release is built", () => {
  it("skips when only docs, tests, scripts, the TV package or workflows changed", () => {
    commit({
      "docs/notes.md": "b",
      "tests/a.test.ts": "b",
      "scripts/job.ts": "b",
      "tizen-app/config.xml": "b",
      ".github/workflows/ci.yml": "b",
      "README.md": "b",
      "CLAUDE.md": "b",
    })
    expect(decide(base)).toBe(0)
  })

  it.each([
    ["a page", "src/app/page.tsx"],
    ["the database schema", "prisma/schema.prisma"],
    ["a public file", "public/tv-app/stable/sssp_config.xml"],
    ["the packages", "package-lock.json"],
    ["the Vercel settings", "vercel.json"],
    ["the Next settings", "next.config.ts"],
    ["a Markdown file inside src", "src/content/help.md"],
    ["a folder nobody has listed", "brand-new-folder/file.ts"],
  ])("builds when %s changed", (_what, path) => {
    const before = git("rev-parse", "HEAD")
    commit({ [path]: `changed ${Math.random()}` })
    expect(decide(before)).toBe(1)
  })

  it("builds when a site file changed among many that don't count", () => {
    const before = git("rev-parse", "HEAD")
    commit({ "docs/more.md": "c" })
    commit({ "src/lib/x.ts": "c" })
    commit({ "tests/more.test.ts": "c" })
    expect(decide(before)).toBe(1)
  })

  it("builds when the same commit is redeployed, e.g. after a key changed", () => {
    expect(decide(git("rev-parse", "HEAD"))).toBe(1)
  })

  it("builds when the skip rule itself changed, though it lives in scripts", () => {
    const before = git("rev-parse", "HEAD")
    commit({ "scripts/vercel-ignore.sh": `changed ${Math.random()}` })
    expect(decide(before)).toBe(1)
  })

  it("builds when it cannot tell", () => {
    expect(decide(undefined)).toBe(1)
    expect(decide("")).toBe(1)
    expect(decide("0123456789abcdef0123456789abcdef01234567")).toBe(1)
  })
})

describe("which branches Vercel builds", () => {
  const vercel = JSON.parse(readFileSync(join(process.cwd(), "vercel.json"), "utf8"))
  it("only the release branch, and through the skip rule", () => {
    expect(vercel.git.deploymentEnabled).toEqual({ "*": false, "**": false, release: true })
    expect(vercel.ignoreCommand).toBe("bash scripts/vercel-ignore.sh")
  })
  it("npm run ship moves release forward to main and never forces", () => {
    const pkg = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8"))
    expect(pkg.scripts.ship).toBe("bash scripts/ship.sh")
    const sh = readFileSync(join(process.cwd(), "scripts", "ship.sh"), "utf8")
    expect(sh).toContain('git push origin "$main:refs/heads/release"')
    expect(sh).not.toMatch(/--force|-f\b|\+\$main/)
  })
})
