/**
 * The Samsung app (tizen-app/index.html, written by scripts/tizen-player.ts).
 *
 * The installed app is only this shell. It runs a menu player (player-html.ts)
 * that it keeps on the TV, and swaps in a newer one when a check-in names it,
 * so a new player reaches every TV with a deploy, not an install. Proven on a
 * QM50C (Tizen 7) on 2026-11-29: an update shows in about 2 seconds, a player
 * that does not start is undone, and a restart with no internet still plays.
 *
 * - Start: the player being tried, else the last good one, else the copy
 *   packaged with the app (player.html), so the very first start and a TV
 *   whose storage was wiped still play. The packaged copy also wins when it is
 *   newer, and a saved copy that can't talk to the shell (one from before it)
 *   is dropped, since it would never ask for an update.
 * - A player runs in this same page (document.open/write), so it keeps the
 *   app's storage, and with it the TV's pairing. A small script put in before
 *   the player's own defines `window.cneShell`:
 *   - `healthy()`: the player started. A version being tried becomes the good one.
 *   - `update(v)`: download that version, check it is whole and is that version,
 *     keep it, say so on screen, restart into it.
 *   - `app`, `player`, `skipped`: what the player puts in its label.
 * - A version that has not said it started within HEALTH_MS is restarted out
 *   of; the next start goes back to the good one and leaves that version alone
 *   until another is released (a version never changes, so trying it again
 *   would only darken the screen again), or until someone picks "Check for
 *   changes now" on the remote. A trial cut short (the TV switched off, the app
 *   closed) is simply tried again, up to TRIAL_STARTS starts. The player says it started once its
 *   first check-in is answered and shown, or fails for want of a network, so a
 *   player that cannot check in is undone (it would never hear of a fix), and a
 *   TV that restarts offline straight after an update keeps it.
 *
 * Old-style JavaScript (ES5, XMLHttpRequest) like the player, for the same TVs.
 */

export const SHELL_KEYS = {
  good: "shell.good",
  goodHtml: "shell.good.html",
  pending: "shell.pending",
  pendingHtml: "shell.pending.html",
  /** "<version>|<starts>": the version on trial, and how many starts it has had. */
  trying: "shell.trying",
  /** Written by the trial timer just before it restarts out of a version that never said it started. */
  failed: "shell.failed",
  skip: "shell.skip",
} as const

/** A trial cut short this many times (power cut, app closed) counts as a failure, so a player that freezes the TV can't loop. */
const TRIAL_STARTS = 2
/** A download that failed is not asked for again this soon. */
const RETRY_DOWNLOAD_MS = 10 * 60_000

/** A new player has this long to say it started: its first check-in gives up after about 21 s. */
export const HEALTH_MS = 30_000

/** `base`: the dashboard's address. `app`: this package's version, from config.xml. */
export function shellHtml({ base, app }: { base: string; app: string }): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ChrisnEddysTV</title>
<style>
html, body { margin: 0; height: 100%; background: #000; overflow: hidden; cursor: none; }
#boot { position: fixed; top: 0; left: 0; right: 0; bottom: 0; display: -webkit-flex; display: flex; -webkit-align-items: center; align-items: center; -webkit-justify-content: center; justify-content: center;
  color: #b9b1ab; font-family: "DM Sans", "Samsung One", Roboto, Arial, sans-serif; font-size: 4vh; }
</style>
</head>
<body>
<div id="boot">Starting the menu</div>
<script>
(function () {
  "use strict";
  var CFG = { base: "${base}", app: "${app}", keys: ${JSON.stringify(SHELL_KEYS)}, healthMs: ${HEALTH_MS}, trialStarts: ${TRIAL_STARTS}, retryMs: ${RETRY_DOWNLOAD_MS} };
  var K = CFG.keys;

  // Put in before the player's own script. Self-contained: it runs in the page the player replaces this one with.
  function runtime(cfg) {
    var K = cfg.keys, busy = false, started = false, box = null, badAt = {};
    function get(k) { try { return window.localStorage.getItem(k); } catch (e) { return null; } }
    function put(k, v) { try { window.localStorage.setItem(k, v); return true; } catch (e) { return false; } }
    function del(k) { try { window.localStorage.removeItem(k); } catch (e) {} }
    // Whole, that version, and calling this app's own dashboard: a player pointed elsewhere could never check in or hear of a fix.
    function isPlayer(h, v) { return !!h && h.indexOf("</html>") > 0 && h.indexOf('var BASE = "' + cfg.base + '"') > 0 && h.indexOf('PLAYER = "' + v + '"') > 0; }
    function skipped() { return get(K.skip) || null; }
    function banner(title, line, ms) {
      function show() {
        if (box && box.parentNode) box.parentNode.removeChild(box);
        box = document.createElement("div");
        box.setAttribute("style", "position:fixed;left:50%;bottom:5vh;-webkit-transform:translateX(-50%);transform:translateX(-50%);z-index:2147483647;" +
          "background:#14100d;background:rgba(20,16,13,0.9);color:#ede6e1;padding:2.2vh 4vh;border-radius:1.6vh;max-width:80vw;text-align:center;" +
          "font-family:'DM Sans','Samsung One',Roboto,Arial,sans-serif");
        box.innerHTML = "<div style='font-size:3.4vh;font-weight:700'><span style='display:inline-block;width:1.6vh;height:1.6vh;border-radius:50%;background:#f4af2d;margin-right:1.4vh'></span>" +
          title + "</div><div style='font-size:2.4vh;color:#b9b1ab;margin-top:0.8vh'>" + line + "</div>";
        document.body.appendChild(box);
        var mine = box;
        if (ms) setTimeout(function () { if (mine.parentNode) mine.parentNode.removeChild(mine); }, ms);
      }
      if (document.body) show(); else document.addEventListener("DOMContentLoaded", show);
    }

    if (cfg.note === "fail") banner("That update didn't start", "Back on the last menu until the next version is out.", 10000);
    // A version on trial is restarted out of unless it says it started; the next start undoes it.
    if (cfg.trial) setTimeout(function () { if (started) return; put(K.failed, cfg.player); window.location.reload(); }, cfg.healthMs);

    window.cneShell = {
      app: cfg.app,
      player: cfg.player,
      skipped: skipped(),
      healthy: function () {
        if (started) return;
        started = true;
        if (!cfg.trial || get(K.pending) !== cfg.player) return;
        var h = get(K.pendingHtml);
        // No room: drop the old copy and try again; failing that, try this version again next start rather than skip it.
        if (!put(K.goodHtml, h)) { del(K.goodHtml); if (!put(K.goodHtml, h)) { del(K.trying); return; } }
        put(K.good, cfg.player);
        del(K.pending); del(K.pendingHtml); del(K.trying); del(K.failed); del(K.skip);
        banner("Menu updated", "It's on the newest version.", 6000);
      },
      retry: function () { del(K.skip); badAt = {}; },
      update: function (v) {
        if (busy || !v || v === cfg.player || v === skipped()) return;
        if (badAt[v] && Date.now() - badAt[v] < cfg.retryMs) return;
        busy = true;
        var x = new XMLHttpRequest();
        function give() { busy = false; badAt[v] = Date.now(); }
        x.open("GET", cfg.base + "/api/tv/player/" + encodeURIComponent(v), true);
        x.timeout = 60000;
        x.onload = function () {
          var h = x.responseText;
          if (x.status !== 200 || !isPlayer(h, v) || !put(K.pendingHtml, h)) { del(K.pendingHtml); give(); return; }
          put(K.pending, v);
          del(K.trying); del(K.failed);
          banner("Updating the menu", "Back in a moment.", 0);
          setTimeout(function () { window.location.reload(); }, 2500);
        };
        x.onerror = x.ontimeout = give;
        x.send();
      }
    };
  }

  function get(k) { try { return window.localStorage.getItem(k); } catch (e) { return null; } }
  function put(k, v) { try { window.localStorage.setItem(k, v); } catch (e) {} }
  function del(k) { try { window.localStorage.removeItem(k); } catch (e) {} }
  function versionOf(h) { var m = /PLAYER = "([^"]+)"/.exec(h || ""); return m ? m[1] : null; }
  function whole(h, v) { return !!h && !!v && h.indexOf("</html>") > 0 && h.indexOf("var BASE =") > 0 && versionOf(h) === v; }
  // A player from before the shell (5, and the 2026-11-29 test copies on the .245) never asks it for an
  // update: run one and the TV stays on it for good.
  function talks(h) { return !!h && h.indexOf("cneShell") > 0; }

  function run(html, v, note, trial) {
    var cfg = { base: CFG.base, app: CFG.app, keys: K, healthMs: CFG.healthMs, retryMs: CFG.retryMs, player: v, note: note, trial: trial };
    var tag = "<script>(" + runtime.toString() + ")(" + JSON.stringify(cfg) + ");</" + "script>";
    var at = html.indexOf("<head>");
    html = at >= 0 ? html.slice(0, at + 6) + tag + html.slice(at + 6) : tag + html;
    // Only once this page has fully loaded: document.open() while a page is loading does nothing, and the
    // player would be written into this page. Not DOMContentLoaded: on a QM50C (Tizen 7) a player put in
    // from there never ran (2026-11-30); from "load" it does.
    function go() { document.open(); document.write(html); document.close(); }
    if (document.readyState === "complete") go();
    else window.addEventListener("load", go);
  }

  function missing() { document.getElementById("boot").textContent = "The menu player is missing. Reinstall ChrisnEddysTV."; }
  // The copy inside the package, read from the TV itself; null when it can't be read.
  function packaged(then) {
    var x = new XMLHttpRequest(), done = false;
    function give(h) { if (done) return; done = true; then(h && whole(h, versionOf(h)) ? h : null); }
    x.open("GET", "player.html", true);
    x.onload = function () { give(x.responseText); };
    x.onerror = function () { give(null); };
    x.send();
  }

  var note = null, pending = get(K.pending), tried = (get(K.trying) || "").split("|");
  var starts = tried[0] === pending ? Number(tried[1]) || 0 : 0;
  if (pending && starts > 0 && (get(K.failed) === pending || starts >= CFG.trialStarts)) {
    // It never said it started: undo, and leave that version alone.
    put(K.skip, pending);
    del(K.pending); del(K.pendingHtml); del(K.trying); del(K.failed);
    note = "fail";
    pending = null;
  }
  if (pending && whole(get(K.pendingHtml), pending) && talks(get(K.pendingHtml))) {
    put(K.trying, pending + "|" + (starts + 1));
    run(get(K.pendingHtml), pending, null, true);
    return;
  }
  // The saved copy, by its own version (a power cut between keeping a copy and noting its version still
  // starts it), unless it can't talk to this shell or the package carries a newer one.
  var goodHtml = get(K.goodHtml), good = versionOf(goodHtml), saved = whole(goodHtml, good) && talks(goodHtml);
  if (goodHtml && !saved) { del(K.goodHtml); del(K.good); }
  packaged(function (h) {
    var v = h ? versionOf(h) : null;
    if (saved && (!h || Number(good) >= Number(v))) run(goodHtml, good, note, false);
    else if (h) run(h, v, note, false);
    else missing();
  });
})();
</script>
</body>
</html>
`
}
