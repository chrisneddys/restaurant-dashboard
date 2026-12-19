import type { NextConfig } from "next";
import bundleAnalyzer from "@next/bundle-analyzer";

const withBundleAnalyzer = bundleAnalyzer({
  enabled: process.env.ANALYZE === "true",
});

const nextConfig: NextConfig = {
  outputFileTracingRoot: __dirname,
  outputFileTracingIncludes: {
    "/": ["./prisma/**/*"],
  },
  serverExternalPackages: ["@prisma/client", "bcryptjs"],
  reactCompiler: true,
  // `next dev` prints every server action call with its arguments; the developer keys unlock takes a password.
  logging: { serverFunctions: false },
  experimental: {
    // @radix-ui/react-* used to fill this list — 17 entries, one per
    // component still on the pre-Counter design. All of them are gone from
    // package.json now (Counter's own primitives replaced Radix), so an
    // entry naming a package that isn't a dependency has nothing to
    // optimize; removed rather than left as dead config.
    optimizePackageImports: ["lucide-react", "date-fns"],
    // Keep a page the app just showed for 5 minutes, so tapping back to a
    // tab or day already seen shows it at once instead of asking the server
    // again (measured 2026-12-19: a phone tab switch is ~320 ms from the
    // server, ~20 ms from this cache). Next's default for dynamic pages is
    // 0 s; this was 30 s. Figures only move at the syncs (a few times a day)
    // and on the owner's own saves, and a server action that calls
    // revalidatePath/revalidateTag, or a router.refresh(), clears it early.
    staleTimes: { dynamic: 300 },
  },
  images: {
    formats: ["image/webp", "image/avif"],
    deviceSizes: [640, 750, 828, 1080, 1200, 1920, 2048, 3840],
    imageSizes: [16, 32, 48, 64, 96, 128, 256, 384],
    remotePatterns: [],
  },
  // Files in `public/` get Vercel's default `max-age=0, must-revalidate`, so a
  // phone asked again for every picture on every page view and waited a round
  // trip before drawing it. These are stock pictures that change only with a
  // deploy: keep them a week, and for a month after that show the copy on
  // hand at once while checking for a new one in the background.
  async headers() {
    const keep = [{ key: "Cache-Control", value: "public, max-age=604800, stale-while-revalidate=2592000" }]
    return [
      { source: "/menu-photos/:file*", headers: keep },
      { source: "/ingredient-photos/:file*", headers: keep },
      { source: "/:file(checks-logo|logo|logo-stacked|logo-wordmark).png", headers: keep },
    ]
  },
  compress: true,
  generateEtags: true,
  poweredByHeader: false,
};

export default withBundleAnalyzer(nextConfig);
