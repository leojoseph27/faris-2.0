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
import type { TKey } from "@/lib/i18n";
import { Tooltip } from "@/components/Tooltip";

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
  const { t } = useI18n();
  return (
    <Tooltip label={t("a11yNotifications")}>
      <button
        type="button"
        aria-label={unread > 0 ? t("a11yNotificationsUnread").replace("{n}", String(unread)) : t("a11yNotifications")}
        onClick={onClick}
        className="relative flex h-[44px] w-[44px] items-center justify-center rounded-full text-charcoal transition active:bg-charcoal/10"
      >
        <Bell className="h-[20px] w-[20px]" strokeWidth={2} />
        {unread > 0 && (
          <span
            data-testid="notif-badge"
            className="absolute end-[3px] top-[3px] flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-[#E23B3B] px-[4px] text-[11px] font-bold leading-none text-white ring-2 ring-white"
          >
            {unread > 9 ? "9+" : unread}
          </span>
        )}
      </button>
    </Tooltip>
  );
}

const TYPE_TITLE: Record<string, TKey> = {
  task_assigned: "notifTypeAssigned",
  task_reassigned_removed: "notifTypeRemoved",
  task_rescheduled: "notifTypeRescheduled",
  task_time_updated: "notifTypeTimeUpdated",
  task_details_updated: "notifTypeDetailsUpdated",
  task_cancelled: "notifTypeCancelled",
};

function timeLabel(iso: string, lang?: string): string {
  // Arabic: Arabic month names and ص / م, but Western digits like the rest of the app.
  return new Intl.DateTimeFormat(lang === "ar" ? "ar-KW-u-nu-latn" : "en-GB", {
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
  const { t, lang } = useI18n();
  if (!open) return null;
  const hasUnread = items.some((n) => !n.read);
  return (
    <div
      className="animate-fade-in fixed inset-0 z-[70] flex flex-col bg-gradient-to-b from-[#F7F8FF] to-[#EDF1FF]"
      role="dialog"
      aria-modal="true"
      aria-label={t("a11yNotifications")}
      style={{ paddingTop: "env(safe-area-inset-top)", paddingBottom: "env(safe-area-inset-bottom)", paddingLeft: "env(safe-area-inset-left)", paddingRight: "env(safe-area-inset-right)" }}
    >
      <div className="flex items-center justify-between gap-[8px] px-4 pt-4">
        <Tooltip label={t("back")}>
          <button
            type="button"
            aria-label={t("back")}
            onClick={onClose}
            className="flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-full bg-[#ECEEF6] text-charcoal transition active:scale-95"
          >
            <span className="text-[20px] font-bold">✕</span>
          </button>
        </Tooltip>
        <div className="flex min-w-0 items-center gap-[8px]">
          <BellRing className="h-[20px] w-[20px] shrink-0 text-[#6C5CE7]" strokeWidth={2.1} />
          <h1 className="min-w-0 truncate text-[19px] font-bold text-charcoal">{t("a11yNotifications")}</h1>
        </div>
        <button
          type="button"
          onClick={onMarkAll}
          disabled={!hasUnread}
          className="flex h-[44px] shrink-0 items-center gap-[6px] rounded-full bg-[#ECEEF6] px-[14px] text-[13px] font-semibold text-charcoal transition active:scale-95 disabled:opacity-40"
        >
          <CheckCheck className="h-[16px] w-[16px]" strokeWidth={2.1} />
          {t("notifMarkAllRead")}
        </button>
      </div>

      <div className="mt-3 min-h-0 flex-1 overflow-y-auto px-4 pb-8">
        {loading && items.length === 0 ? (
          <p className="mt-10 text-center text-[15px] text-charcoal/50">{t("notifLoading")}</p>
        ) : items.length === 0 ? (
          <div className="mt-16 flex flex-col items-center gap-3 text-center" data-testid="notifications-empty">
            <span className="flex h-[64px] w-[64px] items-center justify-center rounded-full bg-white shadow-sm">
              <BellOff className="h-[26px] w-[26px] text-charcoal/40" strokeWidth={1.8} />
            </span>
            <p className="text-[16px] font-bold text-charcoal">{t("notifEmptyTitle")}</p>
            <p className="max-w-[280px] text-[14px] leading-snug text-charcoal/55">
              {t("notifEmptyBody")}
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
                      <span className="text-[15px] font-bold text-charcoal">{TYPE_TITLE[n.type] ? t(TYPE_TITLE[n.type]) : n.title}</span>
                    </span>
                    <bdi className="shrink-0 text-[12px] font-medium text-charcoal/55">{timeLabel(n.createdAt, lang)}</bdi>
                  </span>
                  <span dir="auto" className="mt-[3px] block text-[14px] leading-snug text-charcoal/70">{n.body}</span>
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
export type NotificationSettingState =
  | "enabled"
  | "disabled"
  | "denied"
  | "unsupported";

/** Premium switch matching the Staff PWA design language. */
export function Toggle({ checked, onChange, disabled }: { checked: boolean; onChange: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={onChange}
      className="group flex h-[44px] w-[62px] shrink-0 items-center justify-center rounded-full disabled:opacity-40"
    >
      <span
        aria-hidden="true"
        className={`relative block h-[30px] w-[54px] rounded-full transition-colors duration-200 ${
          checked ? "bg-[#6C5CE7]" : "bg-[#C9CCD6]"
        }`}
      >
        <span
          className={`absolute top-[3px] h-[24px] w-[24px] rounded-full bg-white shadow-md transition-[inset-inline-start] duration-200 ${
            checked ? "start-[27px]" : "start-[3px]"
          }`}
        />
      </span>
    </button>
  );
}

function stateLabel(state: NotificationSettingState, t: (k: TKey) => string): string {
  return state === "enabled"
    ? t("notifStateEnabled")
    : state === "denied"
      ? t("notifStateDenied")
      : state === "unsupported"
        ? t("notifStateUnsupported")
        : t("notifStateDisabled");
}

/**
 * Notifications settings sheet — the single place notifications are turned
 * ON or OFF. OFF is the default for everyone: the browser permission is
 * requested ONLY when the member explicitly moves the toggle to ON, and it
 * is never requested again automatically (a denial keeps everything OFF
 * and explains the device-settings route instead).
 *
 * Toggling OFF unsubscribes THIS device only (server-side subscription
 * removed); the member's other devices and the notification history are
 * untouched, and notifications can be re-enabled at any time.
 */
export function NotificationSettingsSheet({
  open,
  onClose,
  state,
  grantedOff,
  platform,
  busy,
  error,
  onEnable,
  onDisable,
}: {
  open: boolean;
  onClose: () => void;
  state: NotificationSettingState;
  busy: boolean;
  error: string | null;
  onEnable: () => void;
  onDisable: () => void;
  /** Permission is granted but this device is not subscribed yet. */
  grantedOff?: boolean;
  /** Decides which device-settings route the denied state explains. */
  platform?: "ios" | "android" | "other";
}) {
  const { t } = useI18n();
  if (!open) return null;
  const denied = state === "denied";
  const unsupported = state === "unsupported";
  const enabled = state === "enabled";
  return (
    <div
      className="animate-fade-in fixed inset-0 z-[70] flex flex-col bg-gradient-to-b from-[#F7F8FF] to-[#EDF1FF]"
      role="dialog"
      aria-modal="true"
      aria-label={t("notifSettingsTitle")}
      style={{ paddingTop: "env(safe-area-inset-top)", paddingBottom: "env(safe-area-inset-bottom)", paddingLeft: "env(safe-area-inset-left)", paddingRight: "env(safe-area-inset-right)" }}
    >
      <div className="flex items-center justify-between gap-[8px] px-4 pt-4">
        <Tooltip label={t("back")}>
          <button
            type="button"
            aria-label={t("back")}
            onClick={onClose}
            className="flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-full bg-[#ECEEF6] text-charcoal transition active:scale-95"
          >
            <span className="text-[20px] font-bold">✕</span>
          </button>
        </Tooltip>
        <div className="flex min-w-0 items-center gap-[8px]">
          <BellRing className="h-[20px] w-[20px] shrink-0 text-[#6C5CE7]" strokeWidth={2.1} />
          <h1 className="min-w-0 truncate text-[19px] font-bold text-charcoal">{t("a11yNotifications")}</h1>
        </div>
        <span className="h-[44px] w-[44px]" aria-hidden="true" />
      </div>

      <div className="mt-4 flex-1 px-5">
        <div className="rounded-[22px] border border-[#E4E6F0] bg-white px-[18px] py-[16px] shadow-sm">
          <div className="flex items-center justify-between gap-[12px]">
            <div className="min-w-0">
              <p className="text-[16px] font-bold text-charcoal">{t("notifPushTitle")}</p>
              <p
                className={`mt-[2px] text-[13px] font-semibold ${
                  state === "enabled" ? "text-[#1A8F36]" : denied || unsupported ? "text-[#B42318]" : "text-charcoal/50"
                }`}
                data-testid="notif-state"
              >
                {stateLabel(state, t)}
              </p>
            </div>
            <Toggle
              checked={enabled}
              disabled={busy || denied || unsupported}
              onChange={() => (enabled ? onDisable() : onEnable())}
            />
          </div>
          <p className="mt-[10px] text-[14px] leading-snug text-charcoal/60">
            {denied
              ? platform === "ios"
                ? t("notifBodyDeniedIos")
                : platform === "android"
                  ? t("notifBodyDeniedAndroid")
                  : t("notifBodyDenied")
              : unsupported
                ? t("notifBodyUnsupported")
                : enabled
                  ? t("notifBodyEnabled")
                  : grantedOff
                    ? t("notifBodyGrantedOff")
                    : t("notifBodyOff")}
          </p>
          {busy && (
            <p className="mt-[8px] flex items-center gap-[8px] text-[13px] font-semibold text-charcoal/50" role="status">
              <span className="h-[14px] w-[14px] animate-spin rounded-full border-2 border-charcoal/30 border-t-[#6C5CE7]" />
              {t("notifUpdating")}
            </p>
          )}
          {error && (
            <p role="alert" className="mt-[8px] text-[13px] font-semibold text-end-red">
              {error}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
