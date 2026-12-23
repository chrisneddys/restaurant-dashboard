import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"

// The two incident reporters are run by `.github/scripts/report-workflow-*.sh`
// as `npx --yes tsx scripts/...`, in jobs that never run `npm ci`. Nothing
// from node_modules exists there, so everything they import (directly or
// through another file) must be a Node built-in or a file in this repo.
//
// On 2026-11-29 a usage-meter import was added to both. It reached
// `@vercel/functions`, the "close incident on recovery" step threw on every
// run, and the daily sales sync's first job failed after doing its work, so
// the per-store sync never started and the dashboard had no sales for two days.
const REPORTERS = ["scripts/report-workflow-failure.ts", "scripts/report-workflow-recovery.ts", "scripts/file-live-errors.ts"]

const ROOT = path.resolve(__dirname, "../..")
const IMPORT = /(?:^|\n)\s*(?:import|export)\s+(?:type\s+)?(?:[^"'\n]*?\sfrom\s+)?["']([^"']+)["']|(?:import|require)\(\s*["']([^"']+)["']\s*\)/g

function resolveFile(from: string, spec: string): string {
  const base = path.resolve(path.dirname(from), spec)
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")]) {
    if (existsSync(candidate) && !candidate.endsWith(path.sep) && path.extname(candidate)) return candidate
  }
  throw new Error(`cannot resolve ${spec} from ${path.relative(ROOT, from)}`)
}

/** Every package (not built-in, not a repo file) the file reaches, with the file that imports it. */
function packagesReachedFrom(entry: string): string[] {
  const seen = new Set<string>()
  const found: string[] = []
  const queue = [path.join(ROOT, entry)]
  while (queue.length) {
    const file = queue.pop()!
    if (seen.has(file)) continue
    seen.add(file)
    const source = readFileSync(file, "utf-8")
    for (const match of source.matchAll(IMPORT)) {
      // `import type` is erased by tsx and never loaded.
      if (/^\s*(?:import|export)\s+type\s/.test(match[0].trim())) continue
      const spec = match[1] ?? match[2]
      if (spec.startsWith("node:")) continue
      if (spec.startsWith(".")) queue.push(resolveFile(file, spec))
      else found.push(`${spec} (imported by ${path.relative(ROOT, file)})`)
    }
  }
  return found
}

describe("cron incident reporters", () => {
  it.each(REPORTERS)("%s loads without node_modules", (entry) => {
    expect(packagesReachedFrom(entry)).toEqual([])
  })
})
