# TVs That Update Themselves — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The installed Samsung app becomes a shell that runs a saved player and swaps in newer ones from the dashboard (with on-screen messages and automatic undo); the dashboard shows each TV's versions and can push one to update now.

**Architecture:** `shell-html.ts` generates `tizen-app/index.html`; the player (`player-html.ts`) is also packaged as `tizen-app/player.html` and served per version from `/api/tv/player/[version]`. Versions ride on the existing device label, so check-ins cost nothing extra. The Screens page gets Pictures/TVs tabs built from the mockups.

**Tech Stack:** Next.js 16 route handlers, Prisma 7, Redis (Upstash), Pusher REST, vitest + acorn (ES5 check), Counter components.

**Spec:** `docs/superpowers/specs/2026-11-30-tv-self-update-design.md`

## Global Constraints

- TV code (shell and player) is ES5 only: no `fetch`, `=>`, `let/const`, template literals, `?.`, `??`, spread. Checked with acorn `ecmaVersion: 5`.
- No extra request, Redis command or DB write per normal check-in.
- `PLAYER_VERSION` becomes `"6"`.
- Health window: 60 s. Banner after update: 6 s. Rollback banner: 10 s.
- localStorage keys: `shell.good`, `shell.good.html`, `shell.pending`, `shell.pending.html`, `shell.trying`, `shell.skip`.
- Player route: `GET /api/tv/player/[version]`, 404 unless `version === PLAYER_VERSION`, CORS `*`, `Cache-Control: public, max-age=31536000, immutable`, honours `tvShutDown`.
- Device label suffix: ` · app <x.y.z>` (app only), ` · player <N>`, then ` · skipped <v>` while a skip is active.
- Skip lasts 6 h (`shell.skip` stores `"<v>|<untilMs>"`). Healthy = player calls `cneShell.healthy()` at the end of start-up (no network needed).
- A test pins a fingerprint (sha1 of `playerHtml({base:DASHBOARD_ORIGIN, app:true})`) beside `PLAYER_VERSION`; changing the player without bumping both fails.
- Every adapter query filtered by `accountId`. Pages read session, pass `accountId`.
- Counter rules: tokens only, `npm run tokens` passes, no page importing Prisma/actions directly (actions via `@/lib/counter/actions`).
- Commit by path (`git add <files>`), never `-A`.

## Review Focus

1. A TV that restarts with no internet right after an update was saved as pending — must still run the pending player (it's in localStorage) and confirm without the network. Test: shell boot with pending set and no network → runs pending, `healthy()` promotes it.
2. A TV powered off during the 60 s window — the next start rolls back once, then the TV retries that version only if a *newer* one appears (skip is per version). Test: skip prevents re-download of the same version; a newer version is still taken.
3. A saved Redis answer from before a deploy — must report the new `PLAYER_VERSION`. Test in Task 2.
4. Download returns a player of a different version (CDN/old deploy) or truncated HTML — rejected, TV stays put. Test in Task 4.
5. Old app (3.2.x, no shell) gets the new player label logic — must not break: player without `window.cneShell` behaves as today. Test in Task 3.

---

### Task 1: Version parsing and history events (server core)

**Files:**
- Modify: `src/lib/screens/core.ts` (add `tvVersions`, `compareVersions`)
- Modify: `src/lib/screens/events.ts` (`ScreenEventKind` gains `"updated"`)
- Modify: `src/lib/screens/limits.ts` (`PLAYER_VERSION = "6"`)
- Test: `tests/lib/screens/core.test.ts`

**Interfaces:**
- Produces: `tvVersions(device: string | null | undefined): { app: string | null; player: string | null; skipped: string | null }`; `compareVersions(a: string, b: string): number` (numeric dotted compare, `"3.10.0" > "3.9.1"`).

- [ ] Test: `tvVersions("Tizen 7.0 · 1920x1080 · app 3.3.0 · player 6")` → `{ app: "3.3.0", player: "6" }`; `tvVersions("Tizen 7.0 · 1920x1080")` → both null; `tvVersions("Browser · 1920x1080 · player 6")` → app null; `drawsFullHd` still true for the long label; `compareVersions("3.10.0","3.9.1") > 0`, `compareVersions("6","6") === 0`.
- [ ] Run `npx vitest run tests/lib/screens/core.test.ts` → FAIL.
- [ ] Implement both functions (regexes `/·\s*app\s+([\d.]+)/`, `/·\s*player\s+([\w.-]+)/`).
- [ ] Run → PASS. Commit.

### Task 2: Server reports and serves the current player; records updates

**Files:**
- Modify: `src/lib/screens/data.ts` (`serve()` and the unpaired saved hit stamp `player: PLAYER_VERSION`; `readContent` records an `updated` event when the label's versions change)
- Create: `src/app/api/tv/player/[version]/route.ts`
- Test: `tests/lib/screens/player-route.test.ts`, extend `tests/lib/screens/refresh-one.test.ts` or a new `tests/lib/screens/served-version.test.ts`

**Interfaces:**
- Consumes: `tvVersions`, `compareVersions` (Task 1), `recordScreenEvent`.
- Produces: route returning `playerHtml({ base: new URL(req.url).origin, app: true })`.

- [ ] Tests: (a) a saved paired answer with `player: "5"` is served with `player: "6"`; same for a saved unpaired answer. (b) route `GET /api/tv/player/6` → 200, `content-type text/html`, `access-control-allow-origin *`, cache header as constrained, body contains `PLAYER = "6"`; `/api/tv/player/5` → 404; with `SERVICE_SHUTDOWN_AT` set → 503. (c) `readContent` with stored device `… · app 3.2.1 · player 5` and incoming `… · app 3.3.0 · player 6` creates one `screenEvent` `{ kind: "updated", device: <new label> }` inside the existing transaction; same versions, different resolution → no event. Mock Prisma as the existing screens tests do.
- [ ] Run → FAIL. Implement. Run → PASS. Commit.

### Task 3: Player talks to the shell and labels its versions

**Files:**
- Modify: `src/lib/screens/player-html.ts`
- Test: `tests/lib/screens/player-html.test.ts`

**Interfaces:**
- Consumes: `window.cneShell` (Task 4): `{ app: string, player: string, healthy(): void, update(v: string): void }`.
- Produces: player calls `cneShell.healthy()` once at the end of start-up; calls `cneShell.update(c.player)` when `APP && cneShell && c.player !== PLAYER`; `deviceLabel()` appends ` · app <cneShell.app>` when present, always ` · player <PLAYER>`, and ` · skipped <cneShell.skipped>` when that is set. `cneShell` also exposes `skipped: string | null`.

- [ ] Tests: fingerprint test (sha1 of the app player equals the pinned value for `PLAYER_VERSION`, failure message says to bump); app script contains `cneShell.healthy()` and `cneShell.update(`; still parses as ES5; hosted page keeps `reloadOnce`; when `window.cneShell` is undefined (evaluate the app script in a jsdom/vm sandbox with stubbed XHR) nothing throws and no `update` is attempted.
- [ ] Run → FAIL. Implement. Update the module docblock bullet about reloading. Run → PASS. Commit.

### Task 4: The shell

**Files:**
- Create: `src/lib/screens/shell-html.ts` — `shellHtml({ base, app }: { base: string; app: string }): string`
- Modify: `scripts/tizen-player.ts` (writes `tizen-app/index.html` = shell, `tizen-app/player.html` = player; reads app version from `tizen-app/config.xml`)
- Modify: `tizen-app/build.sh` (copies `player.html`), `tizen-app/config.xml` (`version="3.3.0"`), `tizen-app/README.md`
- Test: `tests/lib/screens/shell-html.test.ts`, update `tests/lib/screens/player-html.test.ts` (committed copies), `tests/lib/screens/tizen-app.test.ts`

**Interfaces:**
- Consumes: `PLAYER_VERSION`, `playerHtml`, `DASHBOARD_ORIGIN`.
- Produces: `window.cneShell` as in Task 3; boot order and storage keys per Global Constraints; validation `isPlayer(html, version)` = contains `</html>` and `var BASE =` and `PLAYER = "<version>"`.

Behaviour (from the proven spike, `/private/tmp/claude-501/-Users-vardanvanyan-restaurant-dashboard/634867b9-0a11-4e9a-9e96-4b1f3eaf3aa8/scratchpad/spike-tv/app/index.html`): boot → rollback if `shell.trying === shell.pending` → else run pending (set `trying`) → else run good → else XHR `player.html`. Run = inject `<script>` defining `window.cneShell` right after `<head>`, then `document.open/write/close`. `update(v)`: ignore if `v === running`, `v === shell.skip`, or busy; XHR `${base}/api/tv/player/${v}` (60 s timeout) → `isPlayer` → save pending → banner → reload after 2.5 s. 60 s after start of a pending run without `healthy()` → `location.reload()`. Banner: bottom-centre pill, `#14100d` at 0.9, text `#ede6e1`, accent `#f4af2d` dot, 3.4vh title / 2.4vh line.

- [ ] Tests (run the shell's script in a vm sandbox with fake `localStorage`, `XMLHttpRequest`, `document.open/write/close`, timers):
  - first boot with nothing saved fetches `player.html` and writes it with `window.cneShell` injected before the player's own script;
  - pending + not yet tried → writes pending, sets `shell.trying`;
  - pending + `trying === pending` → writes good, sets `shell.skip`, banner text contains "didn't start";
  - `healthy()` during a pending run → `shell.good` = that version, pending keys cleared;
  - `update("7")` with a body that says `PLAYER = "6"` → rejected, no pending saved;
  - `update(skipVersion)` within 6 h → no request; after 6 h → requests; `update("8")` while "7" is skipped → requests;
  - script parses as ES5 and matches none of the player test's forbidden patterns.
  - committed `tizen-app/index.html` equals `shellHtml(...)`, `tizen-app/player.html` equals the app player; `build.sh` copies `player.html`; config access list unchanged.
- [ ] Run → FAIL. Implement; `npx tsx scripts/tizen-player.ts`. Run → PASS. Commit.

### Task 5: Package hosting

**Files:**
- Modify: `tizen-app/build.sh` (optional 2nd arg channel `stable|test`; copies `.wgt` + `sssp_config.xml` to `public/tv-app/<channel>/`)
- Modify: `src/proxy.ts` matcher (skip `tv-app/`)
- Modify: `tizen-app/README.md` (Custom App address `https://dashboard.chrisneddys.com/tv-app/stable/`)
- Test: `tests/lib/screens/tizen-app.test.ts`, `tests/app/tv-proxy-skip.test.ts`

- [ ] Tests: build.sh mentions `public/tv-app/`; proxy skips `/tv-app/stable/sssp_config.xml`.
- [ ] Run → FAIL. Implement. Run → PASS. Commit. (No `.wgt` committed in this task; the first release commits one.)

### Task 6: TVs data and actions

**Files:**
- Modify: `src/lib/counter/adapters/screens.ts` (`ScreenRow` gains `app: string | null; player: string | null; history: { at: string; app: string | null; player: string | null }[]`; `ScreensData` gains `latest: { app: string | null; player: string }`; one extra parallel query for `screenEvent` `kind: "updated"`, `where: { accountId }`, newest 60, grouped by `tv` tag; 5 per screen)
- Modify: `src/lib/counter/actions/screens.ts` (`updateTvNow(screenId: string): Promise<ScreensResult>`; `identifyScreen(screenId: string): Promise<ScreensResult>`), both owner + `accountId` scoped, both `pingTvs([tokenHash])`; identify sets that one screen's `identifyUntil`.
- Test: `tests/lib/counter/adapters/screens.test.ts` (or existing adapter test), `tests/lib/screens/set-pictures.test.ts` pattern for actions.

- [ ] Tests: `latest.player` is `PLAYER_VERSION`; `latest.app` is the highest reported app; history only from this account; `updateTvNow` on another account's screen → `{ ok: false }` and no ping; on own → pings exactly that token hash.
- [ ] Run → FAIL. Implement. Run → PASS. Commit.

### Task 7: The TVs tab (desk and phone)

Load `counter-page` skill and DESIGN.md "Page layout" first.

**Files:**
- Modify: `src/app/dashboard/(counter)/screens/screens-client.tsx` (page tabs Pictures | TVs via the Counter tabs component, `?tab=tvs` with `useUrlParam`)
- Create: `src/app/dashboard/(counter)/screens/tvs-tab.tsx` (answer line, figures strip, TV list ≤ 8 rows, detail via `ModalDialog` on desk / `PhoneSheet` on phone, Update now with press-and-hold on touch, Show its name, history)
- Modify: `src/styles/counter-screens.css` (TVs tab styles, tokens only)
- Test: `tests/app/screens-tvs-tab.test.tsx`

Copy from the mockups: answer "Both TVs are on and up to date. Nothing needs you." / "<name> is on player <n>, one behind."; pills On / Behind / Off / Waiting; button "Update now" (touch: "Hold to update"); "Show its name on the TV"; history line "Updated to app <a> · player <p>"; a TV with `skipped` shows "Player <v> didn't start on this TV. It went back to <p> and will try again by itself." and no Update now button.

- [ ] Tests: renders tabs; TVs tab lists each screen with its versions; a screen with `player !== latest.player` shows Behind and the answer names it; Update now calls `updateTvNow(id)`; no colour literals (covered by `npm run tokens`).
- [ ] Run → FAIL. Implement. Run → PASS. `npm run tokens && npm run lint:hooks`. Commit.

### Task 8: Gate, real TV, release

- [ ] Full gate: `npm test && npm run tokens && npm run lint:hooks && npx tsc --noEmit && npm run typecheck:scripts && npm run build`.
- [ ] `npm run fidelity -- --grep screens` (dev server + DB; report a fixture precondition if missing).
- [ ] Test shell on the .245 against a preview deployment (build with a test `base` and an extra `<access>` for the preview host, never committed): update arrives, banner shows, `healthy` confirms; restore production build 3.3.0 via `sdb`.
- [ ] Install 3.3.0 on the .245, then the .213, via `sdb` (last manual install). `graphify update .`. Open PR.
