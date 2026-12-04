import type { NextConfig } from "next";

const lowMemoryBuild = process.env.GEO_LOW_MEMORY_BUILD === "1";
const skipBuildTypecheck = process.env.GEO_SKIP_BUILD_TYPECHECK === "1";

const nextConfig: NextConfig = {
  // Keep loopback origins intact: localhost normalization otherwise turns a
  // customer-host rewrite into an external round trip and drops its tenant headers.
  skipProxyUrlNormalize: true,
  allowedDevOrigins: ["127.0.0.1", "192.168.43.92"],
  typescript: {
    // ECS deployments run `tsc --noEmit` on the runner before this build.
    ignoreBuildErrors: skipBuildTypecheck,
  },
  experimental: {
    ...(lowMemoryBuild ? { cpus: 1 } : {}),
    // The proxy buffers request bodies up to this size; past it a route sees
    // a cut-off body. A seven-model detection report is over 10MB, the
    // default. nginx allows 32MB.
    proxyClientMaxBodySize: "32mb",
  },
  turbopack: {
    root: process.cwd(),
  },
  poweredByHeader: false,
  headers() {
    return [
      {
        // Account, billing and admin pages perform sensitive actions, so they
        // must not be framed by other sites. Same-origin report previews
        // (report-history-dialog) still embed /api/reports/.../view.
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
        ],
      },
      // Keep the one-time authorization code out of Referer on the clean callback redirect.
      ...["/api/publishing-official/callback", "/api/publishing-official/wechat/callback", "/api/publishing-official/wechat/events"].map(source => ({
        source,
        headers: [{ key: "Referrer-Policy", value: "no-referrer" }],
      })),
      ...["/workspace", "/premium-card/:cardId", "/account/premium/cards/:clientId"].map(source => ({
        source,
        headers: [{ key: "Permissions-Policy", value: "camera=(), microphone=(self), geolocation=(), payment=()" }],
      })),
    ];
  },
};

export default nextConfig;
