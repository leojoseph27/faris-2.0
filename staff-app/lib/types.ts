export type AttachmentKind = "photo" | "video" | "audio";

/** An attachment captured live during a task (mirrors the DB rows). */
export interface Attachment {
  id: string;
  kind: AttachmentKind;
  /** Server path under /public/uploads (or blob URL pre-upload). */
  url: string;
  /** Lossless WebP derivative of a photo, if optimisation helped.
   *  The original in `url` stays canonical (admin/PDF use it). */
  optimizedUrl?: string;
  /** Poster frame for video thumbnails/review. */
  poster?: string;
  /** Media duration in seconds (video/audio). */
  duration?: number;
}
