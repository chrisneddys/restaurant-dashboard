# Leaders · leaders.chrisneddys.com

Who runs each Chris N Eddy's store: drag crew and owners into GM, assistant
GM, morning leader, night leader and shift lead seats, score them 1 to 5 and
keep notes. Separate from the dashboard; locked by a PIN.

- Lives in the dashboard repo's `leaders/` folder but is its own app and its own Vercel project (root directory `leaders`); the dashboard never imports it.
- Next.js 16 App Router, `pg` for the database, no ORM.
- Data: the dashboard's Neon database. Reads `Store`, `CrewMember`,
  `HarriShift`, `HarriTimekeepingAlert`; writes only `LeaderPerson` and
  `LeaderSeat` (created by the dashboard repo's
  `prisma/manual-migrations/2026-12-20_leaders-board.sql`). Every query is
  scoped to `LEADERS_ACCOUNT_ID`.
- Sign-in: `LEADERS_PIN`, checked server-side; a signed cookie
  (`LEADERS_SECRET`) lasts 30 days. "Lock" signs out.

Environment variables are listed in `.env.example`.

```
pnpm install
pnpm dev
pnpm test
pnpm typecheck
pnpm build
```
