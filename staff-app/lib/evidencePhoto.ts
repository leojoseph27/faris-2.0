import { mkdir, writeFile } from "fs/promises";
import path from "path";
import { UPLOAD_DIR } from "@/lib/uploads";

/**
 * Saves the face-verification evidence photo (the exact frame the staff
 * member's camera captured during the verification flow) into the same
 * private storage used for face photos and attachments:
 *  - Vercel Blob (production): `access: "private"`, served only through the
 *    authorized /api/media-source?ref=v<id> route;
 *  - disk (local dev): /uploads, served by the same authorized route.
 *
 * Returns the stored path (or null if storage is unavailable — the
 * verification itself still succeeds; the report shows the avatar fallback).
 * Never a public URL.
 */
export async function saveEvidencePhoto(
  userId: number,
  buffer: Buffer,
): Promise<string | null> {
  const fileName = `verify-${userId}-${Date.now()}.jpg`;
  if (process.env.BLOB_READ_WRITE_TOKEN) {
    try {
      const { put } = await import("@vercel/blob");
      const blob = await put(`face-verifications/${fileName}`, buffer, {
        access: "private",
        contentType: "image/jpeg",
        addRandomSuffix: false,
      });
      return blob.url;
    } catch (e) {
      console.error(
        "[evidence] Blob upload failed:",
        e instanceof Error ? e.message : e,
      );
      return null;
    }
  }
  try {
    await mkdir(UPLOAD_DIR, { recursive: true });
    await writeFile(path.join(UPLOAD_DIR, fileName), buffer);
    return `/uploads/${fileName}`;
  } catch (e) {
    console.error(
      "[evidence] disk write failed:",
      e instanceof Error ? e.message : e,
    );
    return null;
  }
}
