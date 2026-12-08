import type { NextConfig } from "next";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const pkg = JSON.parse(
  readFileSync(join(process.cwd(), "package.json"), "utf8")
) as { version?: string };

// The resolved version of the bundled Actual API package. Read from the
// installed package so it reflects what actually ships, not the dependency
// range declared in package.json.
const actualApiPkg = JSON.parse(
  readFileSync(
    join(process.cwd(), "node_modules", "@actual-app", "api", "package.json"),
    "utf8"
  )
) as { version?: string };

const SECURITY_HEADERS = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()",
  },
];

const DEMO_BACKEND_HOST = "x-rous-actual-bench-demo.hf.space";

const nextConfig: NextConfig = {
  // Emit a self-contained standalone server (server.js + only the traced
  // runtime node_modules) so the Docker runtime image doesn't carry the full
  // production dependency tree. Output lands in `${distDir}/standalone`.
  output: "standalone",
  // Enable React Compiler via the Turbopack/SWC-native path (top-level in
  // Next.js 16 - promoted out of experimental).
  // babel-plugin-react-compiler remains in devDependencies for Jest only.
  reactCompiler: true,
  // The hosted demo image build runs inside a small memory allowance, and Next's
  // own type check is what exhausts it. CI already runs `npm run typecheck` on
  // every change, so the demo Dockerfile opts out with DEMO_SKIP_TYPECHECK=1.
  // Every other build keeps the full check.
  typescript: { ignoreBuildErrors: process.env.DEMO_SKIP_TYPECHECK === "1" },
  // Server-side, `@actual-app/api` (the Node build, used by automation workers
  // for Direct budgets) is loaded from node_modules rather than bundled: its
  // `dist/` reads `migrations/` and `default-db.sqlite` from beside itself, and
  // tracing keeps them in the standalone image. The browser build is unaffected.
  serverExternalPackages: ["@actual-app/api"],
  experimental: {
    // `src/proxy.ts` runs on every request, and Next buffers a request's body
    // for it up to this size, passing on only that much: past the 10 MB default
    // an upload reached its route cut short. Matches the largest upload a route
    // accepts (a budget archive or a Bench data export, 500 MB, plus the form
    // around it); each route still enforces its own limit.
    proxyClientMaxBodySize: "501mb",
    // On by default since Next 16.5: `next dev` writes a block into AGENTS.md
    // asking coding agents to act on upgrade reminders. Dependency upgrades here
    // are decided by hand and through Dependabot.
    agentUpgrade: false,
  },
  // The public UI and analytics run on Vercel, but the demo API and SQLite
  // metadata live in the stateful Hugging Face Space.
  async rewrites() {
    if (process.env.VERCEL !== "1" || process.env.DEMO_MODE !== "1") {
      return [];
    }

    const backendUrl = process.env.DEMO_BASE_URL?.trim();
    if (!backendUrl) {
      throw new Error("DEMO_BASE_URL is required for the Vercel demo backend proxy.");
    }

    const backend = new URL(backendUrl);
    if (
      backend.protocol !== "https:" ||
      backend.hostname !== DEMO_BACKEND_HOST ||
      backend.port ||
      backend.username ||
      backend.password ||
      backend.pathname !== "/" ||
      backend.search ||
      backend.hash
    ) {
      throw new Error(
        `DEMO_BASE_URL must be the HTTPS origin https://${DEMO_BACKEND_HOST} for the Vercel demo backend proxy.`
      );
    }

    return {
      beforeFiles: [
        {
          source: "/api/:path*",
          destination: `${backend.origin}/api/:path*`,
        },
      ],
    };
  },
  // Use a fresh output directory so Turbopack doesn't try to acquire a
  // lockfile on the root-owned .next/dev/cache from a prior container run.
  // Exception: on Vercel, use the default ".next" - Vercel's Next.js builder
  // hard-expects ".next" and fails to locate a custom distDir, so the demo
  // deployment needs the standard path. CI/Docker keep ".next-build".
  // `ACTUAL_BENCH_DIST_DIR` overrides it so a second dev server can run beside
  // a long-lived one - Next refuses two dev servers sharing an output
  // directory, which is what the documentation screenshot capture needs when a
  // development server is already up.
  distDir: process.env.VERCEL ? ".next" : (process.env.ACTUAL_BENCH_DIST_DIR ?? ".next-build"),
  // Allow the reverse-proxy hostname to reach dev-server infrastructure
  // (HMR, dev overlay, etc.). Without this, Next.js 16 blocks cross-origin
  // requests from origins other than localhost, preventing React from fully
  // hydrating behind a reverse proxy in dev mode.
  // Comma-separated list of hostnames allowed to reach the dev server's HMR
  // websocket. Set NEXT_DEV_ALLOWED_ORIGINS in .env.local when running behind
  // a reverse proxy (e.g. Traefik). Not needed for plain localhost.
  allowedDevOrigins: (process.env.NEXT_DEV_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((h) => h.trim())
    .filter(Boolean),
  // Inject package.json version at build time so the UI always reflects the
  // current release without needing it set in .env files.
  env: {
    NEXT_PUBLIC_APP_VERSION: pkg.version ?? "0.0.0",
    NEXT_PUBLIC_ACTUAL_API_VERSION: actualApiPkg.version ?? "0.0.0",
  },
  poweredByHeader: false,
  // On every response, API included. Pages also get COOP and CORP from
  // `src/proxy.ts`. No `X-XSS-Protection`: the
  // browser filter it controlled is obsolete, and omitting it is the advice.
  headers() {
    return [{ source: "/:path*", headers: SECURITY_HEADERS }];
  },
  // As a config redirect, `/` answers with an empty body; a page calling
  // `redirect()` sent the whole prerendered shell along with the 307.
  redirects() {
    return [{ source: "/", destination: "/connect", permanent: false }];
  },
};

export default nextConfig;
