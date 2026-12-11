import path from "node:path";

// Local dev: trust the staff app's dev CA so the /backend rewrite can
// proxy to the HTTPS staff server (HTTPS is required for iPhone camera
// access). On Vercel the top-level /backend rewrite routes to the staff
// service instead — this app's own rewrite is only a local-dev helper.
//
// NOTE: do NOT add basePath here. The admin pages already live at
// app/admin/* (routes /admin/*), and the single-project Services build
// does not apply next.config basePath — pages serve directly under the
// shared domain's /admin/* paths.
//
// Asset prefix: the admin build's JS/CSS/static assets are served under
// /admin-assets/* so they never collide with the Staff app's own
// /_next/* assets on the shared domain. The root vercel.json routes
// /admin-assets/* to this service, and the service-level beforeFiles
// rewrite below strips the prefix so Next's static handler serves the
// files.
if (
  process.env.NODE_ENV !== "production" &&
  !process.env.STAFF_API_ORIGIN
) {
  process.env.NODE_EXTRA_CA_CERTS = path.join(
    process.cwd(),
    "..",
    "staff-app",
    "certs",
    "blk-rootCA.pem",
  );
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Test/build tooling can set NEXT_DIST_DIR to write its output elsewhere,
  // so it never clobbers the `.next` directory of a concurrently running
  // `next dev` server (same as the staff app's config).
  distDir: process.env.NEXT_DIST_DIR || ".next",
  assetPrefix: "/admin-assets",
  async rewrites() {
    return {
      beforeFiles: [
        { source: "/admin-assets/:path*", destination: "/:path*" },
        // Local dev only: ID-capture / attachment references are relative
        // /api/media-source?ref=… URLs — proxy them to the staff app (in
        // production the shared domain serves them directly).
        {
          source: "/api/media-source",
          destination: `${process.env.STAFF_API_ORIGIN ?? "https://localhost:3300"}/api/media-source`,
        },
        { source: "/backend/:path*", destination: `${process.env.STAFF_API_ORIGIN ?? "https://localhost:3300"}/:path*` },
      ],
    };
  },
};

export default nextConfig;
