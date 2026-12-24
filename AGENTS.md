## Going live

Merging to `main` does not deploy. Production is built from the `release` branch, and Vercel builds no other branch (`vercel.json`). `npm run ship` moves `release` forward to `main` and starts one production build for everything merged since the last ship.

Rules:
- After a merge, say that the work is on `main` and not live yet. Never run `npm run ship` or push to `release` yourself: shipping is the owner's call.
- Never force-push `release`, and never commit to it directly. It only ever moves forward to a commit on `main`.
- Don't push a branch to get a preview link: no branch but `release` builds. For a preview, run `vercel` in the branch's folder, and only when asked.
- Don't remove or loosen `git.deploymentEnabled` or `ignoreCommand` in `vercel.json` to "fix" a missing deployment. A missing deployment means nobody has shipped.
- The full reasons and edge cases (database changes, menu-board restarts, what a skipped build means) are in `CLAUDE.md`, "Going live".

## graphify

This project has a graphify knowledge graph at graphify-out/.

Rules:
- Before answering architecture or codebase questions, read graphify-out/GRAPH_REPORT.md for god nodes and community structure
- If graphify-out/wiki/index.md exists, navigate it instead of reading raw files
- For cross-module "how does X relate to Y" questions, prefer `graphify query "<question>"`, `graphify path "<A>" "<B>"`, or `graphify explain "<concept>"` over grep — these traverse the graph's EXTRACTED + INFERRED edges instead of scanning files
- After modifying code files in this session, run `graphify update .` to keep the graph current (AST-only, no API cost)

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
