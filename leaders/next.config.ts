import type { NextConfig } from "next"

// This app sits in a folder of the dashboard repo. Pin its root here so
// Next does not take the dashboard (the folder above, with its own lockfile)
// for the workspace root and pull in its files.
const root = process.cwd()

const config: NextConfig = {
  poweredByHeader: false,
  turbopack: { root },
  outputFileTracingRoot: root,
  async headers() {
    return [{ source: "/:path*", headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }, { key: "X-Frame-Options", value: "DENY" }, { key: "Referrer-Policy", value: "same-origin" }] }]
  },
}

export default config
