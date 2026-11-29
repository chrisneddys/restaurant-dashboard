# Contributing

Thanks for your interest. This code runs a live restaurant business, so a few rules are stricter than usual. They are listed here. The longer reasoning behind them lives in [`CLAUDE.md`](CLAUDE.md), which is written for AI coding agents (with [`AGENTS.md`](AGENTS.md)) but applies to people too.

## Branch and pull request

1. Branch from an up-to-date `main`.
2. Keep each pull request to one change, and describe what changed and why.
3. Run the quality gate below and make sure it passes before you ask for review.
4. If the change alters a query, include the query count and timing before and after, and show that the figures are identical. See [`docs/README.md`](docs/README.md) for the query rules.

## Quality gate

```bash
npm test && npm run tokens && npm run readme:check && npm run lint:hooks && npx tsc --noEmit && npm run typecheck:scripts && npm run build
```

- `npm run typecheck:scripts` is part of the gate on purpose: `scripts/` sits outside the main tsconfig, so `tsc --noEmit` alone misses a broken import there.
- `npm run lint:hooks` has a warning budget (`--max-warnings`). You may lower it, but never raise it.
- If your change visibly alters a page, also run that page's fidelity check:
  `npm run fidelity -- --grep <pageId>`.
- Changes to money math need contract tests.

## Database

- Run `npm run db:drift` before any schema change. It must report no difference before you start.
- To change the schema, edit `prisma/schema.prisma`, apply it with `prisma db push`, and commit a hand-written SQL file as `prisma/manual-migrations/YYYY-MM-DD_<what>.sql`.
- **Never run `prisma migrate dev`.** It resets the database.
- Never pass `--accept-data-loss`. If `db push` offers to drop data, resolve the drift first as its own change, with the data archived.
- Every query is scoped by `accountId`, which is the tenancy boundary. Store-owned models reach it through `store: { accountId }`.

## Design

Dashboard and phone pages use the **Counter** design system. Read [`DESIGN.md`](DESIGN.md) before you touch any UI. `npm run tokens` enforces the rules mechanically: no colour literals, no generic Tailwind palette classes, and no Prisma imported into a page, among others. A figure shown on two pages must come from one function in `src/lib/counter/`.

## Commit messages

Write the subject as a plain-English sentence. Start with the area when that helps, for example:

```
Store checks: task photos from a live camera view, no gallery
Usage page: flow drawing, hour stacks, month calendar and key dates
```

Describe the outcome, not the mechanics. Put any reasoning in the body.

## Security

Please don't open public issues for vulnerabilities. Report them privately to the maintainer. [`SECURITY.md`](SECURITY.md) describes the security model.

## License

Contributions are released under the [MIT license](LICENSE).
