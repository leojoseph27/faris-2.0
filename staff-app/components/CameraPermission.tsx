"use client";

import { Camera } from "lucide-react";
import { useI18n } from "./I18nProvider";
import PermissionRequest from "./PermissionRequest";
import { cameraPermissionState, requestCameraPermission } from "@/lib/cameraPermission";

/**
 * Custom camera-permission dialog, shown when the staff member opens a
 * camera screen (selfie check, face registration, photo/video capture)
 * and before the browser's native camera prompt.
 *
 * The request made from the Allow tap is a permission check only: its
 * stream is released immediately, and the camera screen opens its own
 * stream through useCamera().
 */
export default function CameraPermission({
  onGranted,
  onNotNow,
}: {
  onGranted: () => void;
  onNotNow: () => void;
}) {
  const { t } = useI18n();
  return (
    <PermissionRequest
      icon={<Camera className="h-[28px] w-[28px] text-[#1A8F36]" strokeWidth={2.2} />}
      probe={cameraPermissionState}
      ask={requestCameraPermission}
      onGranted={onGranted}
      onNotNow={onNotNow}
      text={{
        title: t("camTitle"),
        explain: t("camExplain"),
        note: t("camNote"),
        allow: t("camAllow"),
        requesting: t("camRequesting"),
        deniedTitle: t("camDeniedTitle"),
        deniedBody: t("camDeniedBody"),
        errorTitle: t("camErrorTitle"),
        errorBody: t("camErrorBody"),
        unsupportedTitle: t("camUnsupportedTitle"),
        unsupportedBody: t("camUnsupportedBody"),
      }}
    />
  );
}
