"use client";

import { Bell } from "lucide-react";
import { useI18n } from "./I18nProvider";
import PermissionRequest from "./PermissionRequest";
import {
  notificationPermissionState,
  pushSupported,
  requestNotificationPermission,
} from "@/lib/notifications";

/**
 * Custom notification-permission dialog, in the app's permission-popup
 * design. Notification.requestPermission() is called only from the Allow
 * tap, and only when this browser/context can actually deliver Web Push.
 *
 * Not mounted anywhere yet: the app has no push subscription, so there is
 * no moment at which it needs this permission.
 */
export default function PushPermission({
  onGranted,
  onNotNow,
}: {
  onGranted: () => void;
  onNotNow: () => void;
}) {
  const { t } = useI18n();
  return (
    <PermissionRequest
      icon={<Bell className="h-[28px] w-[28px] text-[#1A8F36]" strokeWidth={2.2} />}
      probe={async () => (pushSupported() ? notificationPermissionState() : "unknown")}
      ask={requestNotificationPermission}
      onGranted={onGranted}
      onNotNow={onNotNow}
      text={{
        title: t("pushTitle"),
        explain: t("pushExplain"),
        note: t("pushNote"),
        allow: t("pushAllow"),
        requesting: t("pushRequesting"),
        deniedTitle: t("pushDeniedTitle"),
        deniedBody: t("pushDeniedBody"),
        errorTitle: t("pushDeniedTitle"),
        errorBody: t("pushDeniedBody"),
        unsupportedTitle: t("pushUnsupportedTitle"),
        unsupportedBody: t("pushUnsupportedBody"),
      }}
    />
  );
}
