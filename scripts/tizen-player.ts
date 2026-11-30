/**
 * Writes the Samsung app's two pages: tizen-app/index.html, the shell that
 * runs and updates the player (src/lib/screens/shell-html.ts), and
 * tizen-app/player.html, the player it starts with (player-html.ts, the same
 * source as the /tv page), pointed at the live dashboard. Run after changing
 * either, or the app's version in config.xml: `npx tsx scripts/tizen-player.ts`.
 * tests/lib/screens/shell-html.test.ts fails while they differ.
 */
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { DASHBOARD_ORIGIN, playerHtml } from "../src/lib/screens/player-html"
import { shellHtml } from "../src/lib/screens/shell-html"

const dir = join(__dirname, "..", "tizen-app")
const app = /\sversion="([\d.]+)"\s+viewmodes/.exec(readFileSync(join(dir, "config.xml"), "utf8"))?.[1]
if (!app) throw new Error("No version in tizen-app/config.xml")
writeFileSync(join(dir, "index.html"), shellHtml({ base: DASHBOARD_ORIGIN, app }))
writeFileSync(join(dir, "player.html"), playerHtml({ base: DASHBOARD_ORIGIN, app: true }))
console.log(`Wrote tizen-app/index.html (shell, app ${app}) and tizen-app/player.html`)
