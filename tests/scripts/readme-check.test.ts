import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import {
  checkLinks,
  checkServices,
  checkVersions,
  checkWorkflows,
  localTargets,
  mappedConnections,
  runReadmeChecks,
  svgText,
} from "../../scripts/lint/readme-check"

const svg = (words: string) => `<svg xmlns="http://www.w3.org/2000/svg"><title>t</title><desc>d</desc><text>${words}</text></svg>`

/** A tiny repo that passes every check; each test breaks one thing. */
function fixture(root: string) {
  const w = (rel: string, body: string) => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
    writeFileSync(path.join(root, rel), body)
  }
  w(
    "README.md",
    [
      "# App",
      '<img src=".github/assets/arch-runtime-light.svg" alt="x">',
      "See [contributing](CONTRIBUTING.md). GitHub Actions runs 1 scheduled workflow.",
      "| Service | Used for |",
      "| Otter | sales |",
      "| Neon Postgres | db |",
      "## Tech stack",
      "| App | Next.js 16 · React 19 (React Compiler) · Python 3.12 |",
      "## Docs",
      "React 18 outside the stack section is not checked.",
    ].join("\n"),
  )
  w("CONTRIBUTING.md", "Back to the [README](README.md).")
  w(
    "docs/README.md",
    ["[Root](../README.md)", "## Scheduled workflows", "| Workflow | What |", "| --- | --- |", "| `sync.yml` | syncs |", "## Other"].join("\n"),
  )
  w(".github/workflows/sync.yml", "on:\n  schedule:\n    - cron: '0 * * * *'\n")
  w(".github/workflows/ci.yml", "on: push\njobs:\n  x:\n    steps:\n      - uses: a\n        with:\n          node-version: 24\n          python-version: '3.12'\n")
  w(".github/assets/arch-runtime-light.svg", svg("Otter → Neon Postgres"))
  w(".github/assets/arch-pipeline-light.svg", svg("1 SCHEDULES"))
  w(".github/assets/stack-light.svg", svg("Next.js 16"))
  w("src/lib/usage/service-list.ts", `export const SERVICES = [\n  { id: "otter", name: "Otter", use: "x" },\n  { id: "neon", name: "Neon", use: "x" },\n]\n`)
  w(
    "src/lib/counter/connections.ts",
    `export const CONNECTIONS = [\n  {\n    id: "neon",\n    name: "Neon Postgres",\n    onMap: true,\n  },\n  {\n    id: "signin",\n    name: "Sign-in",\n    onMap: false,\n  },\n]\n`,
  )
  w("package.json", JSON.stringify({ dependencies: { next: "^16.1.0", react: "^19.2.0" } }))
  w("ml/requirements.txt", "xgboost==2.1.3\n")
  return w
}

describe("readme-check", () => {
  let root: string
  let w: ReturnType<typeof fixture>
  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "readme-check-"))
    w = fixture(root)
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it("passes on the real repository", () => {
    expect(runReadmeChecks(process.cwd())).toEqual([])
  })

  it("passes on a consistent fixture", () => {
    expect(runReadmeChecks(root)).toEqual([])
  })

  it("a. flags a local link or image that does not exist, and ignores URLs, anchors and code", () => {
    expect(localTargets("[a](https://x.y) [b](#top) `[c](nope.md)` [d](docs/x.md#h) <img src=\"i.svg\">")).toEqual(["docs/x.md#h", "i.svg"])
    w("CONTRIBUTING.md", "See [gone](docs/gone.md).")
    const problems = checkLinks(root)
    expect(problems).toHaveLength(1)
    expect(problems[0]).toMatch(/^CONTRIBUTING\.md: links to docs\/gone\.md/)
  })

  it("b. flags a service missing from the README or the drawings", () => {
    w("src/lib/usage/service-list.ts", `export const SERVICES = [\n  { id: "otter", name: "Otter", use: "x" },\n  { id: "neon", name: "Neon", use: "x" },\n  { id: "pusher", name: "Pusher", use: "x" },\n]\n`)
    const problems = checkServices(root)
    expect(problems.some((p) => p.startsWith("README.md:") && p.includes('"Pusher"'))).toBe(true)
    expect(problems.some((p) => p.startsWith(".github/assets/arch-*.svg:") && p.includes('"Pusher"'))).toBe(true)
  })

  it("b. flags an on-map connection that is not in the service list", () => {
    w(
      "src/lib/counter/connections.ts",
      `export const CONNECTIONS = [\n  {\n    id: "stripe",\n    name: "Stripe",\n    onMap: true,\n  },\n]\n`,
    )
    expect(mappedConnections(root)).toEqual([{ id: "stripe", name: "Stripe" }])
    expect(checkServices(root).join("\n")).toMatch(/connections\.ts: "Stripe" \(stripe\) is on the map/)
  })

  it("c. flags a scheduled workflow with no row, a row with no workflow, and a stale count", () => {
    w(".github/workflows/nightly.yml", "on:\n  schedule:\n    - cron: '0 1 * * *'\n")
    let problems = checkWorkflows(root)
    expect(problems.some((p) => p.includes("nightly.yml has no row"))).toBe(true)
    expect(problems.some((p) => p.startsWith("README.md:") && p.includes('"1 scheduled"'))).toBe(true)
    expect(problems.some((p) => p.startsWith(".github/assets/arch-pipeline-light.svg:"))).toBe(true)

    rmSync(path.join(root, ".github/workflows/nightly.yml"))
    rmSync(path.join(root, ".github/workflows/sync.yml"))
    problems = checkWorkflows(root)
    expect(problems.some((p) => p.includes("lists sync.yml, which no longer exists"))).toBe(true)
  })

  it("d. flags a major version that disagrees with package.json, only inside Tech stack", () => {
    expect(checkVersions(root)).toEqual([])
    w("package.json", JSON.stringify({ dependencies: { next: "^17.0.0", react: "^19.2.0" } }))
    const problems = checkVersions(root)
    expect(problems).toContain(
      'README.md: says "Next.js 16", but the project uses Next.js 17. Update README.md\'s Tech stack section.',
    )
    expect(problems.some((p) => p.startsWith(".github/assets/stack-light.svg:"))).toBe(true)
    expect(problems.some((p) => p.includes("React 18"))).toBe(false)
  })

  it("reads only the visible words of an SVG", () => {
    expect(svgText('<svg><style>.x{}</style><text class="a">A &amp; B</text><desc>&lt;code&gt;</desc></svg>')).toBe("A & B\n<code>")
  })
})
