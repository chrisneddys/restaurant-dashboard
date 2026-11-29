## What and why

<!-- What changes, and the reason for it. Link the issue if there is one. -->

## How it was verified

- [ ] The gate from `CLAUDE.md` passes:
      `npm test && npm run tokens && npm run readme:check && npm run lint:hooks && npx tsc --noEmit && npm run typecheck:scripts && npm run build`
- [ ] If a Counter page's rendered UI changed: `npm run fidelity -- --grep <pageId>`
- [ ] README / diagrams updated if this adds or removes a feature, integration, job or major dependency
- [ ] If a query, loader or adapter changed: before/after query count and timing, with identical figures (`docs/query-rules.md`)

<!-- Anything else you ran or checked by hand. -->

## Screenshots

<!-- For UI changes: desk and phone, light and dark where it matters. Delete this section otherwise. -->
