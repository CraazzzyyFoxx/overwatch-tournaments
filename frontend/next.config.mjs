import { fileURLToPath } from "node:url";
import { dirname } from "node:path";
import createNextIntlPlugin from "next-intl/plugin";
import createMDX from "@next/mdx";

const __dirname = dirname(fileURLToPath(import.meta.url));

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");
// Docs articles are imported as modules, not routed as pages, so no
// `pageExtensions`. Turbopack needs plugins by name, not by reference.
const withMDX = createMDX({ options: { remarkPlugins: [["remark-gfm", {}]] } });

// Tunnel hosts (cloudpub/ngrok/…) that `next dev` must accept cross-origin
// requests from. Comma-separated env, so no tunnel name is hardcoded here.
const allowedDevOrigins = (process.env.NEXT_ALLOWED_DEV_ORIGINS ?? "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

// Image hosts the `next/image` optimizer resizes. Comma-separated URL
// patterns (`https://cdn.example.com/aqt/**`), so no deployment's CDN is
// hardcoded here; Next accepts URL objects in `remotePatterns`. Build-time
// value — it is read when `next build` runs. `@/components/ui/image` reads the
// same list and serves any other URL as is.
const imageRemotePatterns = (process.env.NEXT_PUBLIC_IMAGE_REMOTE_PATTERNS ?? "")
  .split(",")
  .map((pattern) => pattern.trim())
  .filter(Boolean)
  .map((pattern) => new URL(pattern));

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Pin the Turbopack workspace root to this directory. Otherwise Next infers the
  // root from lockfiles and can pick a stray parent (e.g. ~/package-lock.json),
  // which breaks module resolution (tailwindcss not found) and prints a warning.
  turbopack: {
    root: __dirname
  },
  // nginx compresses (nginx/nginx.conf, `gzip`). Here it would run on the one
  // event loop that renders every page. Without nginx in front (`next start`,
  // a test) responses are simply not compressed.
  compress: false,
  // Dynamic segments default to a 0s client Router Cache stale time (Next 15+),
  // so every client-side navigation under a `force-dynamic` layout (e.g.
  // /tournaments/[id]/*) refetches that layout's RSC payload from scratch.
  // 30s lets flipping between tabs reuse the just-fetched shell instead of a
  // full round trip on every click.
  experimental: {
    staleTimes: {
      dynamic: 30
    }
  },
  // Only use standalone output in production builds
  ...(process.env.NODE_ENV === "production" && { output: "standalone" }),
  // `src/app/fonts/onest-*.ttf` is read at runtime by the OpenGraph renderer
  // (`src/lib/og/base.ts`), not imported, so nothing traces it on its own and
  // the standalone image would ship without it.
  outputFileTracingIncludes: {
    "/**": ["./src/app/fonts/onest-*.ttf"]
  },
  // Enable polling only inside Docker (native fs watcher doesn't work with bind mounts)
  ...(process.env.DOCKER === "1" && { watchOptions: { pollIntervalMs: 1000 } }),
  // Extra hosts allowed to reach `next dev` through a tunnel (cloudpub, ngrok,
  // …). Comma-separated; unset in every normal setup.
  ...(allowedDevOrigins.length > 0 && { allowedDevOrigins }),
  async rewrites() {
    // Everything is one gateway behind one origin. In production the browser hits
    // nginx and /api/* never reaches Next, so these rewrites are only a fallback
    // for hitting the Next dev server (:3000) directly.
    //
    // Two prefixes now, not six: auth/analytics/balancer/streams/notifications/
    // announcements live inside the version. The legacy spellings are still
    // forwarded so a `next dev` session can exercise the gateway's deprecation
    // rewrite; they go away with it. `/api/health` is a filesystem route and
    // `/bff/*` is this app's own surface — neither is forwarded.
    const gateway = process.env.NEXT_INTERNAL_API_URL?.replace(/\/$/, "");
    if (!gateway) return [];
    const canonical = ["/api/v1", "/api/v2"];
    const legacy = [
      "/api/auth",
      "/api/analytics",
      "/api/balancer",
      "/api/streams",
      "/api/notifications",
      "/api/announcements"
    ];
    return [...canonical, ...legacy].map((prefix) => ({
      source: `${prefix}/:path*`,
      destination: `${gateway}${prefix}/:path*`
    }));
  },
  async redirects() {
    // The developer articles lived at /docs/<slug> before /docs gained the
    // player and organizer sections; the tournament Flow tab became a Bracket
    // sub-tab (the query, e.g. `?node=12`, rides along).
    return [
      {
        source: "/docs/:slug(workspaces|identity|tournaments|registration|matches|balancer|realtime|api|schema)",
        destination: "/docs/dev/:slug",
        permanent: true
      },
      {
        source: "/admin/tournaments/:id(\\d+)/flow",
        destination: "/admin/tournaments/:id/bracket/flow",
        permanent: true
      }
    ];
  },
  images: {
    qualities: [25, 50, 75, 100],
    remotePatterns: imageRemotePatterns
  }
};

export default withNextIntl(withMDX(nextConfig));
