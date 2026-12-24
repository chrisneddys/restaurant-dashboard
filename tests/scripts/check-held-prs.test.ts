import { afterAll, beforeAll, expect, it } from "vitest"
import { execFileSync, spawnSync } from "node:child_process"
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

/**
 * An automatic ship takes all of main live, so it must stop while an earlier
 * change there is held for the owner (#456). Run on a real repo with a fake
 * `gh` that answers per commit.
 */
const SCRIPT = join(process.cwd(), "scripts", "check-held-prs.sh")
let dir = ""
const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { cwd: dir, encoding: "utf8" }).trim()

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "held-prs-"))
  git("init", "-q", "-b", "main")
  git("commit", "-q", "--allow-empty", "-m", "live")
  git("branch", "release")
  git("commit", "-q", "--allow-empty", "-m", "one")
  git("commit", "-q", "--allow-empty", "-m", "two")
  git("remote", "add", "origin", dir)
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

/** `gh` prints `out` for the older of the two unshipped commits, nothing for the other. */
function run(out: string, exit = 0) {
  const held = git("rev-parse", "main~1")
  writeFileSync(join(dir, "gh"), `#!/usr/bin/env bash\ncase "$2" in *${held}*) echo -n "${out}"; exit ${exit};; esac\n`)
  chmodSync(join(dir, "gh"), 0o755)
  return spawnSync("bash", [SCRIPT], {
    cwd: dir,
    encoding: "utf8",
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, GITHUB_REPOSITORY: "o/r", GITHUB_STEP_SUMMARY: "", GITHUB_OUTPUT: join(dir, "out") },
  })
}

it("lets a ship through when nothing between release and main is held", () => {
  expect(run("").status).toBe(0)
  // The exact commit it checked, for the ship step.
  expect(readFileSync(join(dir, "out"), "utf8")).toBe(`sha=${git("rev-parse", "main")}\n`)
})
it("stops the ship and names the held change", () => {
  const r = run("#12 New sign-in")
  expect(r.status).toBe(1)
  expect(r.stdout).toContain("#12 New sign-in")
})
it("stops when GitHub cannot be asked", () => {
  expect(run("", 1).status).not.toBe(0)
})
