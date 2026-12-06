/** Human clock time, e.g. "10:24 AM" (server-side formatting). */
export function fmtClock(isoOrDate: string | Date): string {
  return new Date(isoOrDate).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
}
