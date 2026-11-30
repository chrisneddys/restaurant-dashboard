# TVs that update themselves, and a TVs tab to watch them

2026-11-30 · owner-approved in conversation · proven on the .245 display on 2026-11-29

## Why

Every change to the menu-board player today means rebuilding the Samsung app,
signing it, and installing it on each TV from a laptop on the store's Wi‑Fi
(`sdb` + developer mode, locked to one laptop's address). The owner wants to
push a new version and have every TV pick it up, see which TV is on which
version, and push a TV that is behind. The boards are customer-facing and run
10am–2am, so an update must never leave a screen dark for more than seconds,
and a bad release must undo itself.

## Goals

1. Every player change reaches the TVs with no install: a deploy is enough.
2. The TV shows on screen that it is updating, and that it updated.
3. A new player that fails to start is undone automatically; the TV skips that version.
4. The dashboard shows each TV's app and player version, flags TVs that are behind,
   and can tell a TV to update now. Desk and phone, from the mockups
   (claude.ai/artifact/V1CVuxet6Q6knhEfJkHsgL desk, …/MoB7ifsU5U4pLMdf3HTUmM phone).
5. The rare package (.wgt) update has a hosted home a display's Custom App can point at.

## Non-goals (this change)

- Uptime bars, data used per day, phone push alerts (need web push, which the phone app
  doesn't have). The mockups show them; they come later.
- Remote reboot, screenshots, power, input (need Samsung Partner certificate or an MDC relay).
- Staged "test TV first" rollout for the player. A player version is whatever is deployed;
  the automatic undo is the safety net. (Kept for packages via a `test` channel.)

## Anti-goals

- No extra request, function call, Redis command or database write per check-in.
  Check-ins were cut to the bone in #302 to fit free plans (7 TVs × 16 h/day).
- Never a dark or wrong screen: offline start keeps working from the saved player.
- The hosted `/tv` page keeps working as today.

## Approaches considered

1. **Thin shell + hosted player (chosen).** The installed app is a small shell that runs a
   saved copy of the player and swaps in newer ones from the dashboard. Proven on the .245:
   update in ~2 s, broken player undone after the health window, offline start from the saved copy.
2. **Package updates only (Custom App / URL Launcher).** Every change is a signed .wgt the
   display installs from a URL. Installs only at display start-up, needs a one-time setup
   at each TV with its PIN, and Samsung's format is undocumented. Kept only for rare
   package changes (piece 5).
3. **App loads `/tv` directly (no saved copy).** Simplest, but a TV that restarts without
   internet shows nothing. Rejected: violates the reliability rule.

## Design

### 1. The shell (`tizen-app/index.html`, from `src/lib/screens/shell-html.ts`)

ES5 like the player. On start:
- If a pending version exists and the last start already tried it without it reporting
  healthy → roll back: drop it, remember it as skipped, show "That update didn't start".
- If a pending version exists → mark it as being tried and run it.
- Else run the saved good player; else the copy bundled in the package (`player.html`).

Running a player = take its HTML, inject a small script at the top of `<head>` that defines
`window.cneShell`, then `document.open/write/close`. Same app origin, so the TV's token in
localStorage (its pairing) is untouched.

`window.cneShell` gives the player:
- `app` — the package version (baked in at build from `config.xml`).
- `player` — the version running, or "bundled".
- `healthy()` — the player calls it once it has started; a pending version becomes the
  saved good one. Not called within 60 s → reload, which rolls back.
- `update(version)` — download `GET {DASHBOARD}/api/tv/player/{version}`, check it is a
  complete player of exactly that version, save as pending, show the banner, reload.
  Skipped versions and one already in flight are ignored.

Storage: localStorage keys `shell.good`, `shell.good.html`, `shell.pending`,
`shell.pending.html`, `shell.trying`, `shell.skip`. The player is ~176 KB; two copies fit.

On-screen messages (the owner asked for them): a small dark pill at the bottom centre,
the player's own colours, readable from across the room:
"Updating the menu · downloading" → (reload, ~2 s) → "Menu updated" for 6 s;
"That update didn't start · back on the last one" for 10 s after a rollback.

### 2. Serving the player

`GET /api/tv/player/[version]` returns the app player (`playerHtml({ base: <request origin>, app: true })`)
when `version === PLAYER_VERSION`, else 404. CORS `*`, `Cache-Control: public, max-age=31536000, immutable`
(a version never changes), so the CDN answers repeats. Under `api/tv/`, which the proxy already skips;
it honours `tvShutDown`.

### 3. How a TV learns of a new version (no new requests)

The check-in answer already carries `player`. Two fixes:
- `serve()` in `data.ts` stamps `player: PLAYER_VERSION` when it serves a saved answer (the saved one may
  predate the deploy by up to 6 h). Same for a saved unpaired answer.
- In the app, the player calls `cneShell.update(c.player)` when it differs from its own version
  (it ignores it today). The hosted page keeps its `reloadOnce`.

A TV hears of a deploy at its next check-in (≤ 3 min with the socket, 30 s without).
"Update now" sends the existing Pusher `change` event, which makes the TV check in at once.

`PLAYER_VERSION` moves to "6" with this change.

### 4. Versions reported

The player's device label becomes e.g. `Tizen 7.0 · 1920x1080 · app 3.3.0 · player 6`
(hosted page: `… · player 6`). The server already saves the label only when it changes
(and re-reads the cached answer then), so this costs nothing on a normal day.
`tvVersions(device)` in `core.ts` parses `{ app, player }`. `drawsFullHd` keeps working
(it reads the first `NNNNxNNNN`). `cleanDevice` keeps 120 chars; the label stays well under.

When the saved label changes and the parsed app or player version differs from before,
`readContent` records a `ScreenEvent` of kind `"updated"` (`device` holds the new label),
inside the same transaction that already writes the label — the update history.
A rollback shows as the TV staying on its old version while the current one is newer.

### 5. Package hosting

`./build.sh <profile> [channel]` additionally copies `ChrisnEddysTV.wgt` + `sssp_config.xml` to
`public/tv-app/<channel>/` (`stable` default, `test` for the one TV that goes first), committed with
the release. The proxy matcher skips `tv-app/`. A display's Custom App is pointed at
`https://dashboard.chrisneddys.com/tv-app/stable/` once (README). Untested end to end:
needs someone at a TV with the remote; until then `sdb` from a laptop remains the way.

### 6. The TVs tab

The Screens page gains page tabs: **Pictures** (today's page, unchanged) and **TVs**.
Desk and phone (the phone page renders the same client). Built per `counter-page` and DESIGN.md.

TVs tab, from the mockups:
- Answer line: "Both TVs are on and up to date" / "Right menu board is on player 5, one behind".
- Figures strip: on now, on the latest player, on the latest app.
- List of TVs: name, store, On/Off/Behind pill, app + player version, last seen. Tap → a panel
  (desk: side panel/modal; phone: the drag-down `PhoneSheet`) with: versions, device label,
  last check-in, and actions **Update now** (press-and-hold on phone; tells that TV to check in now)
  and **Show its name** (the existing identify). History: the last `updated` events for that TV.
- "Latest" app version = the highest version reported by any TV (the server doesn't know the
  package version otherwise).

Server action `updateTvNow(screenId)`: owner access, `accountId`-scoped, sends `pingTvs([tokenHash])`.

## Calls made after the builder check (builder's, owner may overrule)

- **Spike code.** The proven shell is outside the repo (the session scratchpad, `spike-tv/app/index.html`);
  it is ported and hardened, not committed as is. The real TV is tested again before release (Task 8).
- **Player version stays hand-bumped, guarded by a test.** A test pins a fingerprint of the generated
  player next to `PLAYER_VERSION`; changing the player without bumping the version (and the fingerprint)
  fails the gate. Keeps readable versions ("player 6") and makes the immutable cache safe.
- **Healthy = the player finished starting up without an error.** It calls `cneShell.healthy()` at the
  end of start-up, which needs no network, so a TV that restarts offline never rolls back a good update.
  A player that starts but draws wrong is not caught by the shell; that is what the dashboard's version
  column and the owner's eyes are for.
- **Skipping is for 6 hours, and visible.** A rolled-back version is skipped for 6 h, then tried once more.
  While skipped, the label carries ` · skipped <v>`, so the TVs tab says "Player 6 didn't start on this
  TV; it went back to 5 and will try again by itself" instead of offering a button that does nothing.
  Update now does not override a skip.

## Left to the builder

- Exact component structure of the TVs tab, within Counter rules (tokens, tabs, ≤ 8 rows).
- Test shape; the gate in CLAUDE.md applies, plus targeted fidelity for the screens page.
- Rolling out: install the new package once on the .245 by `sdb`, watch a real update, then the .213.
