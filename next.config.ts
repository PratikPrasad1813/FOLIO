import type { NextConfig } from "next";

/**
 * Desktop export mode (`npm run build:desktop` → `scripts/build-desktop.mjs`
 * sets NEXT_PUBLIC_DESKTOP_BUILD=1 and prunes web-only routes):
 *
 *   - `output: "export"` emits a fully static `out/` directory, which
 *     `tauri.conf.json` wires as `frontendDist` (window `url: "index.html"`).
 *     The desktop shell is served from local assets, so it boots with zero
 *     network involvement — the root cause of the offline white-screen.
 *   - `images.unoptimized` — no Next image optimizer in a static bundle.
 *   - Security headers move to the deployed web server (Next.js does not
 *     support custom headers with `output: "export"`).
 */

const isDesktopBuild = process.env.NEXT_PUBLIC_DESKTOP_BUILD === "1";

/**
 * Hosting:
 *   - Render / Docker / your own server: `output: "standalone"` (started with `npm start`).
 *   - Vercel: it builds and runs Next.js itself, so it needs no standalone output
 *     (`VERCEL=1` is set by Vercel during the build). See VERCEL_DEPLOYMENT.md.
 */
const isVercel = process.env.VERCEL === "1";

/**
 * On Vercel the site's own address is known to the platform. If APP_URL and
 * NEXT_PUBLIC_APP_URL were not set, use it, so the sitemap, page metadata and
 * redirects still point at the right address. (Set APP_URL yourself for sign-in
 * with Google or GitHub: those providers need the exact address.)
 */
const vercelHost = process.env.VERCEL_ENV === "production" ? process.env.VERCEL_PROJECT_PRODUCTION_URL : process.env.VERCEL_URL;
const inferredAppUrl = isVercel && !process.env.APP_URL && !process.env.NEXT_PUBLIC_APP_URL && vercelHost ? `https://${vercelHost}` : "";

const nextConfig: NextConfig = {
  typescript: {
    ignoreBuildErrors: true,
  },
  devIndicators: false,
  ...(isDesktopBuild
    ? {
        output: "export" as const,
        images: { unoptimized: true },
      }
    : {
        ...(isVercel ? {} : { output: "standalone" as const }),
        ...(inferredAppUrl ? { env: { NEXT_PUBLIC_APP_URL: inferredAppUrl } } : {}),
        // The database migration files are read at run time, so they must ship with the server code.
        outputFileTracingIncludes: { "/*": ["./drizzle/**/*"] },
        async headers() {
          return [
            { source: "/api/:path*", headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }, { key: "Cache-Control", value: "private, no-store" }] },
            { source: "/:path*", headers: [{ key: "X-Content-Type-Options", value: "nosniff" }, { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" }] },
          ];
        },
      }),
};

export default nextConfig;
