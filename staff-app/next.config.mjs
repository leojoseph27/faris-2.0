/**
 * @type {import('next').NextConfig}
 * NEXT_DIST_DIR lets test/build tooling (Playwright audit, CI) write its
 * production build to a separate directory, so it never clobbers the
 * `.next` directory of a concurrently running `next dev` server.
 *
 * /uploads/* is rewritten (beforeFiles, so it wins over static file
 * serving) to /api/media/* — a Range-capable streaming route. Without
 * it, video/audio playback stalls: the player issues byte-range
 * requests while streaming and plain static serving answers 200 with
 * the whole file, so playback pauses roughly every second.
 */
const nextConfig = {
  distDir: process.env.NEXT_DIST_DIR || ".next",
  async rewrites() {
    return {
      beforeFiles: [
        { source: "/uploads/:path*", destination: "/api/media/:path*" },
        // Admin app compatibility: its browser calls use /backend/api/*
        // (the old proxy prefix). In the single-project Services setup
        // the top-level rewrite routes /backend/* here with the prefix
        // still attached — strip it before routing (deterministic,
        // runtime-level; does not rely on the beta path transform).
        { source: "/backend/:path*", destination: "/:path*" },
      ],
      afterFiles: [],
      fallback: [],
    };
  },
};

export default nextConfig;
