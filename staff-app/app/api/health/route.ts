import { NextResponse } from "next/server";
import { mediaStorageHealth } from "@/lib/mediaStorage";

/**
 * Lightweight health check for load-balancer probes. Reports the media
 * storage mode (C3) — never the token or any part of it:
 *   disk  local development / persistent-disk hosting
 *   blob  Vercel Blob (BLOB_READ_WRITE_TOKEN present)
 *   + configured:false on Vercel without a token (uploads refuse 503)
 */
export async function GET() {
  const storage = mediaStorageHealth();
  return NextResponse.json({
    ok: true,
    service: "blk-staff",
    storage: {
      mode: storage.mode,
      runtime: storage.runtime,
      configured: storage.configured,
    },
  });
}
