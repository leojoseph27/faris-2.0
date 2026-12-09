export type AttachmentKind = "photo" | "video" | "audio" | "document";

/** An attachment captured live during a task (mirrors the DB rows). */
export interface Attachment {
  id: string;
  kind: AttachmentKind;
  /**
   * Same-origin, authorised media reference (/api/media-source?ref=…), or a
   * local object URL before the upload finished. Never a storage URL.
   */
  url: string;
  /** Same file as a download. */
  downloadUrl?: string;
  /** Original/display file name (documents show it). */
  fileName?: string;
  /** Content type of the stored file. */
  mime?: string;
  /** Lossless WebP derivative of a photo, if optimisation helped.
   *  The original in `url` stays canonical (admin/PDF use it). */
  optimizedUrl?: string;
  /** Poster frame for video thumbnails/review. */
  poster?: string;
  /** Media duration in seconds (video/audio). */
  duration?: number;
}
