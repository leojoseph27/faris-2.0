"use client";

/**
 * Staff notification centre: bell with unread badge, the history sheet and
 * the push-enable card.
 *
 * History comes from Neon (GET /api/staff/notifications) so it survives
 * refreshes and sign-in cycles, and it is kept even when a device is
 * offline and push delivery has to be retried. Everything is scoped to the
 * authenticated member by the server.
 */

import { Bell, BellOff, CheckCheck, BellRing } from "lucide-react";
import { useI18n } from "./I18nProvider";

export interface StaffNotification {
  id: number;
  type: string;
  title: string;
  body: string;
  ticketId: number | null;
  createdAt: string;
  read: boolean;
}

/** Bell with unread badge; sits in the task-list header. */
export function BellButton({ unread, onClick }: { unread: number; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={unread > 0 ? `Notifications, ${unread} unread` : "Notifications"}
      onClick={onClick}
      className="absolute end-0 top-0 flex h-[40px] w-[40px] items-center justify-center rounded-full border border-[#E4E6F0] bg-white/90 shadow-sm transition active:scale-95"
    >
      <Bell className="h-[19px] w-[19px] text-charcoal" strokeWidth={2.1} />
      {unread > 0 && (
        <span
          data-testid="notif-badge"
          className="absolute -end-[4px] -top-[4px] flex h-[19px] min-w-[19px] items-center justify-center rounded-full bg-[#E23B3B] px-[5px] text-[11px] font-bold text-white"
        >
          {unread > 9 ? "9+" : unread}
        </span>
      )}
    </button>
  );
}

function timeLabel(iso: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(new Date(iso));
}

/** Full-screen notification history sheet. */
export function NotificationSheet({
  open,
  onClose,
  items,
  loading,
  onMarkAll,
  onOpenItem,
}: {
  open: boolean;
  onClose: () => void;
  items: StaffNotification[];
  loading: boolean;
  onMarkAll: () => void;
  onOpenItem: (n: StaffNotification) => void;
}) {
  const { t } = useI18n();
  if (!open) return null;
  const hasUnread = items.some((n) => !n.read);
  return (
    <div
      className="animate-fade-in fixed inset-0 z-[70] flex flex-col bg-gradient-to-b from-[#F7F8FF] to-[#EDF1FF]"
      role="dialog"
      aria-modal="true"
      aria-label="Notifications"
      style={{ paddingTop: "env(safe-area-inset-top)", paddingBottom: "env(safe-area-inset-bottom)" }}
    >
      <div className="flex items-center justify-between px-4 pt-4">
        <button
          type="button"
          aria-label={t("back")}
          onClick={onClose}
          className="flex h-[44px] w-[44px] items-center justify-center rounded-full bg-[#ECEEF6] text-charcoal transition active:scale-95"
        >
          <span className="text-[20px] font-bold">✕</span>
        </button>
        <div className="flex items-center gap-[8px]">
          <BellRing className="h-[20px] w-[20px] text-[#6C5CE7]" strokeWidth={2.1} />
          <h1 className="text-[19px] font-bold text-charcoal">Notifications</h1>
        </div>
        <button
          type="button"
          onClick={onMarkAll}
          disabled={!hasUnread}
          className="flex h-[44px] items-center gap-[6px] rounded-full bg-[#ECEEF6] px-[14px] text-[13px] font-semibold text-charcoal transition active:scale-95 disabled:opacity-40"
        >
          <CheckCheck className="h-[16px] w-[16px]" strokeWidth={2.1} />
          Mark all read
        </button>
      </div>

      <div className="mt-3 min-h-0 flex-1 overflow-y-auto px-4 pb-8">
        {loading && items.length === 0 ? (
          <p className="mt-10 text-center text-[15px] text-charcoal/50">Loading…</p>
        ) : items.length === 0 ? (
          <div className="mt-16 flex flex-col items-center gap-3 text-center" data-testid="notifications-empty">
            <span className="flex h-[64px] w-[64px] items-center justify-center rounded-full bg-white shadow-sm">
              <BellOff className="h-[26px] w-[26px] text-charcoal/40" strokeWidth={1.8} />
            </span>
            <p className="text-[16px] font-bold text-charcoal">No notifications yet</p>
            <p className="max-w-[280px] text-[14px] leading-snug text-charcoal/55">
              Updates about your tasks — new assignments, schedule changes and cancellations — will appear here.
            </p>
          </div>
        ) : (
          <ul className="mt-2 flex flex-col gap-[10px]">
            {items.map((n) => (
              <li key={n.id}>
                <button
                  type="button"
                  onClick={() => onOpenItem(n)}
                  className={`w-full rounded-[18px] border px-[16px] py-[13px] text-start transition active:scale-[0.99] ${
                    n.read ? "border-[#E4E6F0] bg-white" : "border-[#D8CFFF] bg-[#F5F3FF]"
                  }`}
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-2">
                      {!n.read && <span className="h-[8px] w-[8px] shrink-0 rounded-full bg-[#6C5CE7]" aria-hidden="true" />}
                      <span className="text-[15px] font-bold text-charcoal">{n.title}</span>
                    </span>
                    <span className="shrink-0 text-[11.5px] font-medium text-charcoal/45">{timeLabel(n.createdAt)}</span>
                  </span>
                  <span className="mt-[3px] block text-[14px] leading-snug text-charcoal/70">{n.body}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/**
 * Push-enable card: explains why notifications help and asks ONCE, from an
 * explicit tap (the browser prompt is only requested on that tap; never
 * repeated after a denial — the card then explains the settings route).
 */
export function PushEnableCard({
  visible,
  subscribed,
  denied,
  unsupportedNote,
  onEnable,
  busy,
  error,
  onDismiss,
}: {
  visible: boolean;
  subscribed: boolean;
  denied: boolean;
  unsupportedNote: string | null;
  onEnable: () => void;
  busy: boolean;
  error: string | null;
  onDismiss: () => void;
}) {
  if (!visible || subscribed) return null;
  return (
    <div
      data-testid="push-enable-card"
      className="animate-fade-in mx-auto mb-[18px] w-full rounded-[20px] border border-[#D8CFFF] bg-white px-[16px] py-[14px] shadow-[0_8px_22px_rgba(108,92,231,0.10)]"
    >
      <div className="flex items-start gap-[12px]">
        <span className="flex h-[40px] w-[40px] shrink-0 items-center justify-center rounded-full bg-[#F1EEFF]">
          <BellRing className="h-[20px] w-[20px] text-[#6C5CE7]" strokeWidth={2.1} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[15px] font-bold text-charcoal">Never miss a task</p>
          <p className="mt-[2px] text-[13.5px] leading-snug text-charcoal/60">
            {denied
              ? "Notifications are turned off for this site. Re-enable them in your browser or device settings, then reload FARIS."
              : unsupportedNote ??
                "Get notified the moment the office assigns, reschedules or cancels one of your tasks — even when FARIS is closed."}
          </p>
        </div>
      </div>
      {error && (
        <p role="alert" className="mt-[8px] text-[13px] font-semibold text-end-red">
          {error}
        </p>
      )}
      <div className="mt-[10px] flex items-center gap-[10px]">
        {!denied && (
          <button
            type="button"
            data-testid="enable-notifications"
            onClick={onEnable}
            disabled={busy}
            className="flex h-[40px] flex-1 items-center justify-center gap-[8px] rounded-full bg-[linear-gradient(180deg,#8A6DFF,#6A4BE6)] text-[14px] font-bold text-white shadow-[0_6px_16px_rgba(106,75,230,0.35)] transition active:scale-[0.98] disabled:opacity-60"
          >
            <BellRing className="h-[16px] w-[16px]" strokeWidth={2.2} />
            Enable Notifications
          </button>
        )}
        <button
          type="button"
          onClick={onDismiss}
          className="h-[40px] rounded-full px-[16px] text-[13px] font-semibold text-charcoal/50"
        >
          Not now
        </button>
      </div>
    </div>
  );
}
