import { describe, expect, it } from "vitest"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const read = (f: string) => readFileSync(join(process.cwd(), "tizen-app", f), "utf8")

/** Samsung's packaging rules, so a rename can't quietly make a package no TV installs. */
describe("ChrisnEddysTV package", () => {
  const config = read("config.xml")
  it("has a 10-character package id that starts the app id", () => {
    const pkg = /package="([^"]+)"/.exec(config)![1]
    expect(pkg).toMatch(/^[A-Za-z0-9]{10}$/)
    expect(/application id="([^"]+)"/.exec(config)![1]).toBe(`${pkg}.ChrisnEddysTV`)
  })
  it("names the TV screen size, and only the dashboard's address and Pusher's socket", () => {
    expect(config).toContain('name="http://tizen.org/feature/screen.size.normal.1080.1920"')
    expect(config.match(/<access [^>]*>/g)).toEqual([
      '<access origin="https://dashboard.chrisneddys.com" subdomains="false"/>',
      '<access origin="wss://pusher.com" subdomains="true"/>',
      '<access origin="https://pusher.com" subdomains="true"/>',
    ])
  })
  it("the build writes the install file a business display reads", () => {
    const sh = read("build.sh")
    expect(sh).toContain("<webtype>tizen</webtype>")
    expect(sh).toContain("usb/SSSP")
  })
  it("a release puts the package where a display's Custom App downloads it, stable or test", () => {
    const sh = read("build.sh")
    expect(sh).toMatch(/channel="\$\{2:-\}"/)
    expect(sh).toContain('public/tv-app/$channel')
    expect(sh).toMatch(/stable\|test/)
  })
})
