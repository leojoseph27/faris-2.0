/**
 * Back-navigation helpers for the Staff app's single-page task screens.
 *
 * A task's details open on top of the task list without a route change, so
 * the system Back (Android button/gesture, iOS Safari swipe) would leave the
 * app. The details therefore push ONE history entry marked with `farisTicket`;
 * Back pops it and the list shows again. A task opened from a notification
 * starts with no earlier entry: the entry is pushed on top of the list so
 * Back still lands on the task list, and the `?ticket=` address is consumed
 * so the list does not immediately open the task again.
 *
 * The marker is merged into the router's own history state (Next.js keeps its
 * bookkeeping there and reloads the page on a state it does not recognise).
 */

export const TICKET_ENTRY = "farisTicket";

type HistoryState = Record<string, unknown> | null;

const state = (): HistoryState => (typeof window === "undefined" ? null : (window.history.state as HistoryState));

/** True when the current history entry is the task-details entry. */
export function onTicketEntry(): boolean {
  return state()?.[TICKET_ENTRY] != null;
}

/** Pushes the task-details entry once (not again while it is already on top). */
export function pushTicketEntry(ticketId: number): void {
  if (typeof window === "undefined" || onTicketEntry()) return;
  try {
    window.history.pushState({ ...(state() ?? {}), [TICKET_ENTRY]: ticketId }, "");
  } catch {
    /* history unavailable: Back falls back to the on-screen control */
  }
}

/** Drops `?ticket=` from the address (same entry, same state) after it was acted on. */
export function consumeTicketParam(): void {
  if (typeof window === "undefined") return;
  try {
    const url = new URL(window.location.href);
    if (!url.searchParams.has("ticket")) return;
    url.searchParams.delete("ticket");
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  } catch {
    /* ignore */
  }
}

/** Pops the task-details entry, if it is the current one. */
export function popTicketEntry(): void {
  if (typeof window !== "undefined" && onTicketEntry()) window.history.back();
}

/* -- Leaving the Staff list for another page (e.g. the inspection form) ----- */

const IN_APP_KEY = "faris:nav:in-app";

/** Call right before an in-app `router.push`, so the next page knows Back has somewhere to go. */
export function markInAppNavigation(): void {
  try {
    window.sessionStorage.setItem(IN_APP_KEY, String(Date.now()));
  } catch {
    /* ignore */
  }
}

/** Read once by the page that was navigated to; true only for an in-app arrival. */
export function arrivedInApp(): boolean {
  try {
    const at = Number(window.sessionStorage.getItem(IN_APP_KEY));
    window.sessionStorage.removeItem(IN_APP_KEY);
    return Number.isFinite(at) && at > 0 && Date.now() - at < 60_000 && window.history.length > 1;
  } catch {
    return false;
  }
}
