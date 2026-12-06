"use client";

import { Mic } from "lucide-react";
import { useI18n } from "./I18nProvider";
import PermissionRequest from "./PermissionRequest";
import { microphonePermissionState, requestMicrophone } from "@/lib/microphone";

/** Maps the helper's states onto the dialog's: anything not granted/denied means "not asked yet". */
async function probeMicrophone(): Promise<"granted" | "denied" | "unknown"> {
  const state = await microphonePermissionState();
  return state === "granted" || state === "denied" ? state : "unknown";
}

/**
 * Custom microphone-permission dialog, shown when the staff member taps
 * Record and before the browser's native microphone prompt.
 *
 * The request made from the Allow tap is a permission check only: its
 * stream is released immediately, and AudioRecorder opens its own stream.
 */
export default function MicrophonePermission({
  onGranted,
  onNotNow,
}: {
  onGranted: () => void;
  onNotNow: () => void;
}) {
  const { t } = useI18n();
  return (
    <PermissionRequest
      icon={<Mic className="h-[28px] w-[28px] text-[#1A8F36]" strokeWidth={2.2} />}
      probe={probeMicrophone}
      ask={requestMicrophone}
      onGranted={onGranted}
      onNotNow={onNotNow}
      text={{
        title: t("micTitle"),
        explain: t("micExplain"),
        note: t("micNote"),
        allow: t("micAllow"),
        requesting: t("micRequesting"),
        deniedTitle: t("micDeniedTitle"),
        deniedBody: t("micDeniedBody"),
        errorTitle: t("micErrorTitle"),
        errorBody: t("micErrorBody"),
        unsupportedTitle: t("micUnsupportedTitle"),
        unsupportedBody: t("micUnsupportedBody"),
      }}
    />
  );
}
