"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { consumeTicketParam, markInAppNavigation, popTicketEntry, pushTicketEntry, onTicketEntry } from "@/lib/staffNav";
import {
  CalendarClock,
  Camera,
  CheckCircle2,
  Globe,
  KeyRound,
  Loader2,
  Settings,
  LogOut,
  Play,
} from "lucide-react";
import Waves from "@/components/Waves";
import SelfieVerification from "@/components/SelfieVerification";
import AttachmentCapture, {
  type CapturePayload,
} from "@/components/AttachmentCapture";
import AttachmentReview from "@/components/AttachmentReview";
import MediaViewer from "@/components/MediaViewer";
import CameraPermission from "@/components/CameraPermission";
import LocationPermission from "@/components/LocationPermission";
import AudioRecorderGate from "@/components/AudioRecorderGate";
import { clearAudioCache, setAudioCacheScope } from "@/lib/audioCache";
import LanguageSheet from "@/components/LanguageSheet";
import PinVerificationFlow from "@/components/PinVerificationFlow";
import ChangePinSheet from "@/components/ChangePinSheet";
import PwaInstallButton from "@/components/PwaInstallButton";
import EndDialog from "@/components/EndDialog";
import { createEndProgress, type EndProgress } from "@/lib/endProgress";
import ConnectionLostPopup from "@/components/ConnectionLostPopup";
import { TicketFullDetails } from "./TicketDetails";
import TaskListScreen, {
  greetingKeyFor,
  ticketClock,
  STATUS_KEY,
  STATUS_STYLE,
  type StaffScreenData,
  type StaffTicket,
} from "@/components/TaskListScreen";
import { useConnectionMonitor } from "@/lib/useConnectionMonitor";
import { useI18n } from "@/components/I18nProvider";
import { BellButton, NotificationSheet, NotificationSettingsSheet, type NotificationSettingState, type StaffNotification } from "@/components/NotificationCenter";
import { pushSupported, notificationPermission, isSubscribed, subscribeToPush, unsubscribeFromPush, prepareSubscribe } from "@/lib/pushClient";
import FitText from "@/components/FitText";
import { fmtHMS } from "@/components/AttachmentReview";
import type { Attachment } from "@/lib/types";
import {
  deleteAttachment,
  deleteAudioLog,
} from "@/lib/actions";
import type { TKey } from "@/lib/i18n";
import { uploadMedia } from "@/lib/uploadClient";
import { compressPhoto, type CompressPhotoResult } from "@/lib/imageCompress";
import { extensionFor } from "@/lib/mediaTypes";
import {
  enqueuePendingItem,
  getPendingItem,
  listPendingItems,
  listRecordings,
  materializeRecording,
  probePendingStorage,
  removePendingItem,
  type PendingItem,
  type ProtectionWarning,
} from "@/lib/pendingMedia";
import { Tooltip } from "@/components/Tooltip";

const USER_KEY = "blk-users-user";
/** The ticket list is refreshed while the member is on the welcome screen. */
const LIST_POLL_MS = 30 * 1000;
/**
 * How long the completed view stays before the app returns to the day's
 * tickets (the session itself is not ended — Part 11).
 */
const LOGOUT_AFTER_COMPLETE_MS = 30 * 1000;
/** Connectivity heartbeat cadence (must match lib/heartbeat.ts server threshold). */
const HEARTBEAT_INTERVAL_MS = 30 * 1000;

type Purpose = "check_in" | "task_start";

/**
 * Per-file upload progress tracking for the End button. Every media file
 * of the active task (photos, videos, audio clips) reports its real
 * XHR byte progress here; the End button's pill fill is derived from the
 * COMBINED bytes, and ending stays disabled until every track is done.
 */
interface MediaTrack {
  /** Bytes that still need to travel to the server. */
  total: number;
  /** Bytes confirmed sent so far (0 until the upload starts). */
  loaded: number;
  phase: "queued" | "uploading" | "processing" | "done" | "failed";
}

type Overlay =
  | "none"
  | "pin"
  | "selfie"
  | "attachments"
  | "review"
  | "end"
  | "language"
  | "location"
  | "task";

interface Session {
  userId: number;
  userName: string;
  taskId: number;
  status: "active" | "completed";
  startedAt: string;
  endedAt: string | null;
  finalSeconds?: number;
  startLat?: number;
  startLng?: number;
  /** The Superadmin ended this task from the admin side. */
  endedByAdmin?: boolean;
  /** The ticket the task executes (NULL for tasks that predate tickets). */
  ticketId: number | null;
  /** The ticket's assigned number; shown for ticket-based tasks. */
  ticketNumber: string | null;
}

/** The state the boot and the check-in/session flow move through. */
type Phase =
  | "loading"
  | "idle" // signed out — Check In is the only primary action
  | "list" // checked in, welcome screen with the day's tickets
  | "ticket" // one ticket selected: its details + the green Start
  | "active" // a task is running (existing active-task screen)
  | "completed"; // the task ended; completion screen until Back to my tasks

/**
 * Loads the member's screen from the session cookie in one call. 401 means
 * signed out / expired (null); anything else is the screen or a thrown
 * error for the caller to surface.
 */
async function fetchSessionView(): Promise<StaffScreenData | null> {
  const res = await fetch("/api/staff/session", { cache: "no-store" });
  if (res.status === 401) return null;
  if (!res.ok) throw new Error(`session ${res.status}`);
  return (await res.json()) as StaffScreenData;
}

function greetingKey(): TKey {
  const h = new Date().getHours();
  if (h < 12) return "greetingMorning";
  if (h < 18) return "greetingAfternoon";
  return "greetingEvening";
}

function fmtMMSS(total: number): string {
  const m = Math.floor(total / 60);
  const s = total % 60;
  return String(m).padStart(2, "0") + ":" + String(s).padStart(2, "0");
}

export default function LaborPage({
  initialOverlay,
}: {
  /** Deep-link support: /staff/task (the active-task view). */
  initialOverlay?: Overlay;
}) {
  const { t, rtl, lang } = useI18n();
  const [booted, setBooted] = useState(false);
  /** Which top-level screen the member is on. */
  const [phase, setPhase] = useState<Phase>("loading");
  /** The server's view of the session: member, check-in and today's tickets. */
  const [view, setView] = useState<StaffScreenData | null>(null);
  /** True while /api/staff/session is being refreshed in the background. */
  const [listRefreshing, setListRefreshing] = useState(false);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [audio, setAudio] = useState<Attachment[]>([]);
  const [cameraReturnTo, setCameraReturnTo] = useState<"none" | "review">("none");
  const [audioRecording, setAudioRecording] = useState(false);
  /** Real upload progress per photo/video capture (audio lives in audioQueue). */
  const [mediaTracks, setMediaTracks] = useState<Record<string, MediaTrack>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Why the last Check In or Start was refused server-side. The
      translation KEY is stored (never the translated text), so the
      message follows the active language — including when the member
      switches language while the notice is on screen. */
  const [flowError, setFlowError] = useState<TKey | null>(null);
  /**
   * The previous task was stopped by an administrator after its completed
   * view had already passed (device offline): said on the home screen.
   */
  const [endedByAdminNotice, setEndedByAdminNotice] = useState(false);
  const [endError, setEndError] = useState<string | null>(null);
  const [ending, setEnding] = useState(false);
  /** The End Task pill's 1 → 75 → 100% counter (lib/endProgress). It
      lives outside the pill so the value survives the confirm and
      location dialogs, and 100% is reached only on the server's
      confirmation. */
  const endProgressRef = useRef<EndProgress | null>(null);
  if (endProgressRef.current === null) endProgressRef.current = createEndProgress();
  const endProgress = endProgressRef.current;
  /** Guards completeTask itself: the ending state updates a render late,
      and the completion request must be sent exactly once per attempt. */
  const endRequestInFlightRef = useRef(false);
  useEffect(() => {
    if (!ending) endProgress.reset();
  }, [ending, endProgress]);
  // Leaving the screen mid-end: stop the counter (unmount only).
  useEffect(() => () => endProgress.reset(), [endProgress]);
  /** "Yes, End Task" was confirmed: the location dialog is showing. */
  const [endLocationPrompt, setEndLocationPrompt] = useState(false);
  /** A camera screen the user asked to open, waiting for the camera-permission step. */
  const [cameraGate, setCameraGate] = useState<"selfie" | "attachments" | null>(null);
  const [now, setNow] = useState(Date.now());
  const [overlay, setOverlay] = useState<Overlay>(initialOverlay ?? "none");
  const [busy, setBusy] = useState(false);
  /** Full-screen media viewer state: the list it was opened from + index. */
  const [mediaViewer, setMediaViewer] = useState<{
    list: Attachment[];
    index: number;
  } | null>(null);
  /**
   * The face verification in flight and what it is for: Check In, or the
   * second verification for the selected ticket. `verified` holds the
   * identity and the single-use token until the location fix arrives.
   */
  const [verifyPurpose, setVerifyPurpose] = useState<Purpose | null>(null);
  /**
   * Two-step identity: which sensitive action the PIN screen will authorise.
   * `endVerification` carries the combined token from the PIN+face flow
   * until the end-location fix arrives; `pinToken` does the same for the
   * face step of check_in / task_start. Both live in memory only.
   */
  const [pinFlow, setPinFlow] = useState<{
    purpose: "check_in" | "task_start" | "end_task";
    taskId: number | null;
  } | null>(null);
  const [pinToken, setPinToken] = useState<string | null>(null);
  const [endVerification, setEndVerification] = useState<string | null>(null);
  const [showChangePin, setShowChangePin] = useState(false);
  const [verified, setVerified] = useState<{
    userId: number;
    name: string;
    token: string;
    tokenExpiresAt: string;
  } | null>(null);
  /** The ticket selected on the welcome screen (started by the green Start). */
  const [selectedTicket, setSelectedTicket] = useState<StaffTicket | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  /** Storage-protection warnings of the current device (S2/C4). */
  const [protectionWarnings, setProtectionWarnings] = useState<ProtectionWarning[]>([]);
  /** Captures found on the device for the running task (S3b recovery). */
  const [recoveredItems, setRecoveredItems] = useState<PendingItem[]>([]);
  /** The task whose pending media has already been recovered this visit. */
  const recoveredTaskRef = useRef<number | null>(null);
  /**
   * The session expired while a task was running (S4, test 50): the task
   * stays on screen and a fresh face verification re-establishes the
   * session — the server's own guards (ticket uniqueness, one active task)
   * make a duplicate task or report impossible.
   */
  const [reauthNeeded, setReauthNeeded] = useState(false);
  /** The running or finished task shown by the existing active-task screen. */
  const [session, setSession] = useState<Session | null>(null);
  const logout = useCallback(() => {
    localStorage.removeItem(USER_KEY);
    // PWA: drop any other client-side session state (sessionStorage may
    // hold transient flow data); the httpOnly session cookie is cleared by
    // /api/staff/signout, and the per-user audio cache is cleared below.
    try {
      sessionStorage.clear();
    } catch {
      // storage may be unavailable (private mode) — nothing else to do.
    }
    setPhase("idle");
    setView(null);
    setInspections({});
    setAttachments([]);
    setAudio([]);
    setMediaTracks({});
    setAudioRecording(false);
    setVerified(null);
    setVerifyPurpose(null);
    setSelectedTicket(null);
    setFlowError(null);
    setEndedByAdminNotice(false);
    setReauthNeeded(false);
    setProtectionWarnings([]);
    setRecoveredItems([]);
    setSession(null);
    setOverlay("none");
    // Nothing of the signed-out member stays on screen for the next one: the
    // push state is re-derived from the server for whoever signs in next, and
    // the notification list is reloaded for them. (The subscription itself is
    // untouched — see signOutFromList.)
    setPushSubscribed(false);
    setPushSettingsOpen(false);
    setPushError(null);
    setPushBusy(false);
    setNotifOpen(false);
    setNotifications([]);
    setUnread(0);
  }, []);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  // Audio cache lifecycle: scoped to the logged-in staff user; cleared
  // on logout (explicit or automatic). Page refreshes keep the session
  // and therefore keep the cache.
  const sessionUserId = session?.userId;
  useEffect(() => {
    if (sessionUserId != null) {
      setAudioCacheScope(String(sessionUserId));
    } else {
      void clearAudioCache();
    }
  }, [sessionUserId]);

  /** Latest phase, readable from callbacks that outlive a render. */
  const phaseRef = useRef<Phase>("loading");
  phaseRef.current = phase;

  const refresh = useCallback(async () => {
    let next: StaffScreenData | null;
    try {
      next = await fetchSessionView();
    } catch {
      // The server could not answer (network or 5xx): keep the current
      // screen; the connection monitor surfaces the outage.
      return;
    }
    if (!next) {
      // Signed out, expired, or the account is no longer usable.
      if (phaseRef.current === "active" && sessionRef.current?.status === "active") {
        // The task is real and running: keep it on screen and re-establish
        // the session with a fresh check-in (S4) instead of dropping the
        // member out of their work.
        setReauthNeeded(true);
        setVerifyPurpose("check_in");
        setPinFlow({ purpose: "check_in", taskId: null });
        setOverlay("pin");
        return;
      }
      const wasIn = phaseRef.current !== "idle";
      setSession(null);
      setAttachments([]);
      setAudio([]);
      setMediaTracks({});
      setView(null);
      setSelectedTicket(null);
      setPhase("idle");
      if (wasIn) setFlowError("sessionExpired");
      return;
    }
    setView(next);
    const last = next.lastTask;
    if (last && (last.status === "active" || last.status === "completed")) {
      // Media of the task (photos, videos, recordings) comes from the
      // task endpoint — owner-checked against the session cookie.
      try {
        const res = await fetch(`/api/tasks/${last.id}`, { cache: "no-store" });
        if (res.ok) {
          // Media arrives as authorised /api/media-source references (never a
          // storage URL), so it loads again after every refresh.
          const details = (await res.json()) as {
            attachments: Array<{
              id: string;
              kind: "photo" | "video" | "document";
              url: string;
              downloadUrl?: string;
              optimizedUrl?: string;
              fileName?: string;
              mime?: string;
              duration?: number;
            }>;
            audioLogs: Array<{ id: string; url: string; downloadUrl?: string; mime?: string; duration?: number }>;
          };
          setAttachments(
            (details.attachments ?? []).map((a) => ({
              id: String(a.id),
              kind: a.kind,
              url: a.url,
              downloadUrl: a.downloadUrl,
              optimizedUrl: a.optimizedUrl,
              fileName: a.fileName,
              mime: a.mime,
              duration: a.duration,
            })),
          );
          setAudio(
            (details.audioLogs ?? []).map((a) => ({
              id: String(a.id),
              kind: "audio" as const,
              url: a.url,
              downloadUrl: a.downloadUrl,
              mime: a.mime,
              duration: a.duration ?? 0,
            })),
          );
        }
      } catch {
        /* media loads on the next refresh */
      }
    } else {
      setAttachments([]);
      setAudio([]);
    }
    if (last && last.status === "active") {
      // A running task (ticket-based or a legacy task from before tickets)
      // is restored exactly as it is — timer, attachments, recordings.
      setSession({
        userId: next.user.id,
        userName: next.user.name,
        taskId: last.id,
        status: "active",
        startedAt: last.startedAt,
        endedAt: null,
        endedByAdmin: false,
        ticketId: last.ticketId,
        ticketNumber: last.taskNumber,
      });
      setSelectedTicket(null);
      setPhase("active");
      return;
    }
    if (last && last.status === "completed") {
      const finalSeconds = Math.max(
        0,
        Math.round((new Date(last.endedAt ?? last.startedAt).getTime() - new Date(last.startedAt).getTime()) / 1000),
      );
      setSession({
        userId: next.user.id,
        userName: next.user.name,
        taskId: last.id,
        status: "completed",
        startedAt: last.startedAt,
        endedAt: last.endedAt,
        finalSeconds,
        endedByAdmin: last.endedByAdmin,
        ticketId: last.ticketId,
        ticketNumber: last.taskNumber,
      });
      // The completed screen only exists for a while (its own Back control
      // and the timer below return to the list); past it the member is
      // back on the welcome screen — with a notice when the task was
      // stopped by an administrator while this device was away.
      const over =
        last.endedAt != null &&
        Date.now() - new Date(last.endedAt).getTime() >= LOGOUT_AFTER_COMPLETE_MS;
      if (over) {
        setSession(null);
        setAttachments([]);
        setAudio([]);
        setPhase("list");
        if (last.endedByAdmin) setEndedByAdminNotice(true);
        return;
      }
      setPhase("completed");
      return;
    }
    setSession(null);
    setPhase("list");
  }, [t]);

  useEffect(() => {
    void refresh().finally(() => setBooted(true));
  }, [refresh]);

  /* Notifications: bell, history sheet and push subscription            */
  /* ------------------------------------------------------------------ */
  const [notifOpen, setNotifOpen] = useState(false);
  const [notifications, setNotifications] = useState<StaffNotification[]>([]);
  const [notifLoading, setNotifLoading] = useState(false);
  const [unread, setUnread] = useState(0);
  const [pushSettingsOpen, setPushSettingsOpen] = useState(false);
  const [pushSubscribed, setPushSubscribed] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushError, setPushError] = useState<string | null>(null);
  const [pushTick, setPushTick] = useState(0);
  const isIOS = typeof navigator !== "undefined" && /iPad|iPhone|iPod/.test(navigator.userAgent);
  const pushOk = pushSupported();
  const pushDenied = notificationPermission() === "denied";
  const isIOSInstalled = isIOS && ((window.navigator as unknown as { standalone?: boolean }).standalone === true || window.matchMedia?.("(display-mode: standalone)").matches === true);
  // OFF is the default for everyone; the state is derived, never stored
  // client-side as opt-in.
  const pushState: NotificationSettingState = pushSubscribed
    ? "enabled"
    : !pushOk || (isIOS && !isIOSInstalled)
      ? "unsupported"
      : pushDenied
        ? "denied"
        : "disabled";
  // Which completed tasks already have an inspection form (draft or submitted),
  // so the document icon can show it. Fail-soft: without an answer the icons
  // simply show the plain "open the form" state.
  const router = useRouter();
  const [inspections, setInspections] = useState<Record<number, "draft" | "submitted">>({});
  const hasCompleted = Boolean(view?.tickets.some((k) => k.status === "completed"));
  useEffect(() => {
    if (phase !== "list" || !hasCompleted) return;
    let alive = true;
    void (async () => {
      try {
        const res = await fetch("/api/staff/inspections", { cache: "no-store" });
        if (!res.ok || !alive) return;
        const body = (await res.json()) as { inspections?: Array<{ ticketId: number; status: "draft" | "submitted" }> };
        const next: Record<number, "draft" | "submitted"> = {};
        for (const i of body.inspections ?? []) next[i.ticketId] = i.status;
        if (alive) setInspections(next);
      } catch {
        /* keep what is shown */
      }
    })();
    return () => {
      alive = false;
    };
  }, [phase, hasCompleted, view]);
  // The device's push state is re-checked whenever the list is shown.
  useEffect(() => {
    if (phase !== "list") return;
    void (async () => setPushSubscribed(await isSubscribed()))();
  }, [phase, pushTick]);
  // Notification permission can be revoked (or restored) in the device's
  // settings while FARIS stays open in the background: look again when the
  // member comes back, so the setting never shows "on" for a device that can
  // no longer receive.
  useEffect(() => {
    if (phase !== "list") return;
    const onVisible = () => {
      if (document.visibilityState === "visible") setPushTick((n) => n + 1);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [phase]);

  const fetchNotifications = useCallback(async (withLoading: boolean) => {
    if (withLoading) setNotifLoading(true);
    try {
      const res = await fetch("/api/staff/notifications?limit=50");
      if (!res.ok) return;
      const body = (await res.json()) as { notifications: StaffNotification[]; unread: number };
      setNotifications(body.notifications ?? []);
      setUnread(Number(body.unread ?? 0));
    } catch {
      // Offline: the badge keeps its last value; history is on Neon.
    } finally {
      if (withLoading) setNotifLoading(false);
    }
  }, []);

  // Unread badge: refreshed on entering the list, then every 30 s.
  useEffect(() => {
    if (phase !== "list" && phase !== "ticket") return;
    void fetchNotifications(false);
    const timer = window.setInterval(() => void fetchNotifications(false), 30000);
    return () => window.clearInterval(timer);
  }, [phase, fetchNotifications]);

  const markAllNotificationsRead = async () => {
    await fetch("/api/staff/notifications/read", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ all: true }),
    }).catch(() => undefined);
    setUnread(0);
    setNotifications((list) => list.map((n) => ({ ...n, read: true })));
  };

  /** Opens the task a notification refers to — its CURRENT state is always
      shown from the member's own list (cancelled/reassigned included). */
  const openNotification = async (n: StaffNotification) => {
    if (!n.read) {
      await fetch("/api/staff/notifications/read", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: [n.id] }),
      }).catch(() => undefined);
      setNotifications((list) => list.map((x) => (x.id === n.id ? { ...x, read: true } : x)));
      setUnread((u) => Math.max(0, u - 1));
    }
    setNotifOpen(false);
    if (n.ticketId != null) openTicketById(n.ticketId);
  };

  /** Notifications setting: ON — the member moved the toggle; explain and
      request browser permission now (the only place it is ever requested). */
  const enablePush = async () => {
    setPushBusy(true);
    setPushError(null);
    const result = await subscribeToPush();
    setPushBusy(false);
    if (result.ok) {
      setPushSubscribed(true);
      setPushTick((n) => n + 1);
    } else {
      // Always show the REAL outcome; never leave a silent "off".
      setPushSubscribed(false);
      setPushTick((n) => n + 1);
      const reason = result.reason;
      setPushError(
        reason === "denied"
          ? null // the sheet switches to the denied state with its instructions
          : reason === "dismissed"
            ? t("notifErrDismissed")
            : reason === "not-configured"
              ? t("notifPushUnavailable")
              : reason === "no-worker"
                ? t("notifErrWorker")
                : reason === "subscribe-failed"
                  ? t("notifErrSubscribe")
                  : reason === "unauthorised"
                    ? t("notifErrSession")
                    : reason === "server"
                      ? t("notifErrServer")
                      : reason === "unsupported"
                        ? t("notifStateUnsupported")
                        : t("notifEnableFailed"),
      );
    }
  };

  /** Notifications setting: OFF — unsubscribe THIS device only. Other
      devices, the notification history and the member's account are
      untouched, and the toggle can be switched back on at any time. */
  const disablePush = async () => {
    setPushBusy(true);
    setPushError(null);
    try {
      await unsubscribeFromPush();
      setPushSubscribed(false);
      setPushTick((n) => n + 1);
    } finally {
      setPushBusy(false);
    }
  };
  /** Deep link (notification tap / push message): select the ticket when it
      belongs to the member; anything else simply shows the real list. */
  const openTicketById = useCallback(
    (ticketId: number) => {
      const ticket = view?.tickets.find((k) => k.id === ticketId);
      if (ticket) {
        setFlowError(null);
        setEndedByAdminNotice(false);
        setSelectedTicket(ticket);
        setPhase("ticket");
        pushTicketEntry(ticket.id);
      } else {
        // Not (or no longer) in today's list: refresh so the real state shows.
        void refresh();
      }
    },
    [view, refresh],
  );

  // A notification tap while the PWA is open: the service worker forwards
  // the target URL; navigate without a reload (auth is already live).
  useEffect(() => {
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; url?: string } | undefined;
      if (data?.type === "faris-open-task" && typeof data.url === "string") {
        const id = Number(new URL(data.url, window.location.origin).searchParams.get("ticket"));
        if (Number.isInteger(id) && id > 0) openTicketById(id);
      }
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    return () => navigator.serviceWorker.removeEventListener("message", onMessage);
  }, [openTicketById]);

  // A shared/installed link with ?ticket=<id>: same deep-link behaviour.
  useEffect(() => {
    if (phase !== "list" || !view) return;
    const id = Number(new URLSearchParams(window.location.search).get("ticket"));
    if (!(Number.isInteger(id) && id > 0)) return;
    // Act on the link ONCE. Left in the address it would reopen the task the
    // moment Back returns to the list (the "stuck on the task page" bug).
    consumeTicketParam();
    openTicketById(id);
  }, [phase, view, openTicketById]);

  // System Back (Android button / gesture, iOS Safari swipe) on the task
  // details returns to the task list instead of leaving the app.
  useEffect(() => {
    const onPop = () => {
      if (phaseRef.current === "ticket" && !onTicketEntry()) {
        setFlowError(null);
        setSelectedTicket(null);
        setPhase("list");
      }
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  // Welcome screen: the ticket list follows the server (Part 18) — polling
  // every 30 s and on tab focus, on the list AND the details screen (a
  // ticket cancelled while its details are open is caught by the start
  // route's own guards). While a task runs the active screen owns
  // the timer, so polling stops there.
  useEffect(() => {
    if (phase !== "list" && phase !== "ticket") return;
    const tick = () => {
      setListRefreshing(true);
      void fetchSessionView()
        .then((next) => {
          if (!next) {
            setSession(null);
            setView(null);
            setPhase("idle");
            setFlowError("sessionExpired");
            return;
          }
          setView(next);
          // An Admin may have created or rescheduled tickets: just refresh
          // the list. A task started elsewhere cannot happen (one session,
          // one device) and a stop is surfaced by the heartbeat below.
        })
        .catch(() => undefined)
        .finally(() => setListRefreshing(false));
    };
    const id = setInterval(tick, LIST_POLL_MS);
    const onFocus = () => tick();
    window.addEventListener("focus", onFocus);
    return () => {
      clearInterval(id);
      window.removeEventListener("focus", onFocus);
    };
  }, [phase, t]);

  /** Latest session, readable from callbacks that outlive a render. */
  const sessionRef = useRef<Session | null>(null);
  sessionRef.current = session;

  /**
   * The server reported that the task on screen is no longer active —
   * the Superadmin stopped it. Nothing more can be saved under the task
   * (uploads are refused server-side), so pending uploads are dropped,
   * recording stops and the task's real end state is loaded, which
   * switches to the completed view with its task-ended message.
   */
  const remoteEndedTaskRef = useRef<number | null>(null);
  const handleRemoteEnd = useCallback(
    async (taskId: number) => {
      const current = sessionRef.current;
      if (!current || current.taskId !== taskId || current.status !== "active") return;
      // Heartbeat and uploads can all report the same end: act once.
      if (remoteEndedTaskRef.current === taskId) return;
      remoteEndedTaskRef.current = taskId;
      setMediaTracks({});
      setAudioQueue([]);
      queueRef.current = [];
      setAudioRecording(false);
      setCameraGate(null);
      setEndLocationPrompt(false);
      setEnding(false);
      setEndError(null);
      setOverlay("none");
      await refresh();
    },
    [refresh],
  );

  /** Opens the full-screen viewer for a specific item in a list. */
  const openViewer = useCallback(
    (list: Attachment[], id: string) => {
      const index = list.findIndex((a) => a.id === id);
      if (index >= 0) setMediaViewer({ list, index });
    },
    [],
  );

  /**
   * Face verification succeeded → show the custom location explainer.
   * The geolocation request (and the native browser prompt) only happens
   * after the user taps "Allow Location" on that screen — never
   * automatically. The single-use token of the verification travels with
   * the identity until the location fix arrives; a failed location fix
   * never consumes it (the member can retry the location dialog).
   */
  function handleVerified(result: {
    userId: number;
    name: string;
    photoDataUrl: string;
    similarity: number;
    token: string;
    tokenExpiresAt: string;
  }) {
    setError(null);
    setVerified({ userId: result.userId, name: result.name, token: result.token, tokenExpiresAt: result.tokenExpiresAt });
    setOverlay("location");
  }

  /**
   * Check In (Part 9, Stage 1): the verified identity + its check_in token
   * + the GPS fix create the check-in record and the httpOnly session.
   * No task is created and no timer starts. A refused check-in leaves no
   * record; the member can retry the location (the token survives until it
   * is actually consumed by the server).
   */
  async function completeCheckIn(pos: GeolocationPosition) {
    const who = verified;
    if (!who) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/staff/checkins", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token: who.token,
          location: { lat: pos.coords.latitude, lng: pos.coords.longitude },
        }),
      });
      const body = (await res.json().catch(() => null)) as { error?: string; code?: string } | null;
      setBusy(false);
      if (!res.ok) {
        if (body?.code === "token_used" || body?.code === "token_expired" || body?.code === "token_invalid") {
          // The verification token is gone (expired while locating): the
          // face step must be repeated — nothing was recorded.
          setFlowError("verifyAgain");
          setVerified(null);
          setVerifyPurpose(null);
          setOverlay("none");
          return;
        }
        setFlowError("checkInFailed");
        setOverlay("none");
        return;
      }
      // Check-in row created, session cookie set: welcome screen — or, on

  /* ------------------------------------------------------------------ */
      // a re-authentication, the restored active task.
      setVerified(null);
      setVerifyPurpose(null);
      setOverlay("none");
      setReauthNeeded(false);
      await refresh();
    } catch {
      setBusy(false);
      setFlowError("checkInFailed");
      setOverlay("none");
    }
  }

  /**
   * The ticket's Start (Part 10): the second face verification's
   * task_start token + the start location + the ticket as seen (revision)
   * start the task in one backend transaction. The task carries the
   * ticket's number — no manual entry anywhere.
   */
  async function startSelectedTicket(pos: GeolocationPosition) {
    const who = verified;
    const ticket = selectedTicket;
    if (!who || !ticket) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/staff/tickets/${ticket.id}/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token: who.token,
          location: { lat: pos.coords.latitude, lng: pos.coords.longitude },
          expectedRevision: ticket.revision,
        }),
      });
      const body = (await res.json().catch(() => null)) as
        | { ok?: boolean; error?: string; code?: string; task?: { id: number; taskNumber: string; startTime: string } }
        | null;
      setBusy(false);
      if (!res.ok || !body?.task) {
        setVerified(null);
        setVerifyPurpose(null);
        setSelectedTicket(null);
        setOverlay("none");
        setFlowError(
          body?.code === "token_used" || body?.code === "token_expired" || body?.code === "token_invalid"
            ? "verifyAgain"
            : body?.code === "member_busy"
              ? "busyWithTask"
              : body?.code === "already_started"
                ? "alreadyStarted"
                : body?.code === "stale_revision" ||
                    body?.code === "ticket_cancelled" ||
                    body?.code === "not_today" ||
                    body?.code === "already_completed"
                  ? "taskChanged"
                  : "startFailed",
        );
        await refresh();
        return;
      }
      // The task exists, with the ticket's number as its task number.
      localStorage.setItem(
        USER_KEY,
        JSON.stringify({ id: who.userId, name: who.name }),
      );
      setSession({
        userId: who.userId,
        userName: who.name,
        taskId: body.task.id,
        status: "active",
        startedAt: body.task.startTime,
        endedAt: null,
        startLat: pos.coords.latitude,
        startLng: pos.coords.longitude,
        ticketId: ticket.id,
        ticketNumber: body.task.taskNumber,
      });
      setAttachments([]);
      setAudio([]);
      setMediaTracks({});
      setVerified(null);
      setVerifyPurpose(null);
      setSelectedTicket(null);
      setOverlay("none");
      setPhase("active");
    } catch {
      setBusy(false);
      setVerified(null);
      setVerifyPurpose(null);
      setSelectedTicket(null);
      setOverlay("none");
      setFlowError("startFailed");
    }
  }

  /** What the location dialog is for right now. */
  const locationAction: Purpose | null =
    verifyPurpose === "check_in" ? "check_in" : verifyPurpose === "task_start" ? "task_start" : null;

  /** Runs once the end location was granted: completes the task. */
  async function completeTask(pos: GeolocationPosition) {
    if (!session || endRequestInFlightRef.current) return;
    endRequestInFlightRef.current = true;
    try {
      const res = await fetch(`/api/staff/tasks/${session.taskId}/end`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          location: { lat: pos.coords.latitude, lng: pos.coords.longitude },
          token: endVerification,
        }),
      });
      const body = (await res.json().catch(() => null)) as
        | { ok?: boolean; error?: string; code?: string; endedAt?: string; endedByAdmin?: boolean }
        | null;
      if (!res.ok || !body?.ok) {
        // A task the Superadmin already stopped keeps its stored end: load
        // the real state instead of offering a retry that cannot succeed.
        if (body?.code === "already_ended") {
          setOverlay("none");
          setEnding(false);
          await refresh();
          return;
        }
        if (
          body?.code === "token_used" ||
          body?.code === "token_expired" ||
          body?.code === "token_invalid" ||
          body?.code === "pin_missing" ||
          body?.code === "token_purpose" ||
          body?.code === "token_task" ||
          body?.code === "token_member"
        ) {
          // The verification died (expired while locating, replay, wrong
          // task): redo the PIN+face flow — nothing was recorded.
          setFlowError("verifyAgain");
          setEndVerification(null);
          setOverlay("none");
          setEnding(false);
          return;
        }
        throw new Error(body?.error ?? "end failed");
      }
      void fetch("/api/report", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ taskId: session.taskId }),
      }).catch(() => undefined);
      // Confirmed: the counter finishes its run (to 75% first if it is
      // still loading, then to 100%) before the completed view replaces
      // the pill. `false` means the end was abandoned meanwhile.
      if (!(await endProgress.finish())) return;
      const endedAt = body.endedAt ?? new Date().toISOString();
      const finalSeconds = Math.max(
        0,
        Math.round((new Date(endedAt).getTime() - new Date(session.startedAt).getTime()) / 1000),
      );
      setSession({
        ...session,
        status: "completed",
        endedAt,
        finalSeconds,
        endedByAdmin: Boolean(body.endedByAdmin),
      });
      setOverlay("none");
      setPhase("completed");
    } catch {
      setEndError(t("endError"));
      // The task screen stays: the End Task pill is back to normal and
      // the message sits under it.
      setOverlay("none");
    } finally {
      endRequestInFlightRef.current = false;
      setEnding(false);
    }
  }

  /** Completed screen → back to the day's tickets (Part 11). */
  async function backToTasks() {
    setSession(null);
    setAttachments([]);
    setAudio([]);
    setMediaTracks({});
    setPhase("list");
    await refresh();
  }

  /** Welcome screen → sign out (refused server-side while a task runs). */
  async function signOutFromList() {
    if (signingOut) return;
    setSigningOut(true);
    try {
      const res = await fetch("/api/staff/signout", { method: "POST" });
      if (res.ok) {
        // Signing out ends the SESSION only. The notification preference is
        // not part of it: the device keeps its push subscription (and its
        // registration with this account), so alerts still arrive while
        // signed out and the setting is still on at the next sign-in. Only
        // the member's own "off" switch (disablePush) removes it.
        logout();
      } else {
        const body = (await res.json().catch(() => null)) as { code?: string } | null;
        setFlowError(body?.code === "task_active" ? "busyWithTask" : "sessionExpired");
        if (res.status === 401) logout();
      }
    } catch {
      setFlowError("sessionExpired");
    } finally {
      setSigningOut(false);
    }
  }

  const handleSaveCapture = useCallback(
    async (payload: {
      blob: Blob;
      kind: "photo" | "video" | "document";
      mime?: string;
      fileName?: string;
      duration?: number;
      poster?: string;
      uploadId?: string;
      onProgress?: (percent: number) => void;
      /** The photo is being compressed (before any byte is uploaded). */
      onCompressing?: () => void;
      /** The photo was compressed — or deliberately left as it was. */
      onCompressed?: (info: CompressPhotoResult) => void;
    }): Promise<Attachment | null> => {
      if (!session || session.status !== "active") return null;
      // Track this file's REAL byte progress for the End button pill.
      const trackKey = `cap-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      setMediaTracks((prev) => ({
        ...prev,
        [trackKey]: { total: Math.max(1, payload.blob.size), loaded: 0, phase: "uploading" },
      }));
      const noteProgress = (percent: number) => {
        setMediaTracks((prev) => {
          const track = prev[trackKey];
          if (!track || track.phase === "done") return prev;
          return {
            ...prev,
            [trackKey]: {
              ...track,
              loaded: Math.round((percent / 100) * track.total),
            },
          };
        });
        payload.onProgress?.(percent);
      };

      // Photos are re-encoded (WebP, metadata stripped) before upload; the
      // compressed file is what travels and what is stored. Anything that
      // fails here leaves the original untouched.
      let uploadBlob = payload.blob;
      let uploadMime = payload.mime;
      if (payload.kind === "photo") {
        payload.onCompressing?.();
        const compressed = await compressPhoto(payload.blob);
        if (compressed.changed) {
          uploadBlob = compressed.blob;
          uploadMime = compressed.mime;
          // Progress is measured against the bytes that will really be sent.
          setMediaTracks((prev) => ({
            ...prev,
            [trackKey]: { ...prev[trackKey], total: Math.max(1, uploadBlob.size) },
          }));
        }
        payload.onCompressed?.(compressed);
      }

      // Never a Server Action: in production the file goes straight to
      // private Blob storage (no 4.5 MB function body limit) and is then
      // registered; locally it is streamed to the upload route. The upload
      // id makes the server-side row idempotent across retries.
      const res = await uploadMedia<{
        attachment: {
          id: string;
          kind: "photo" | "video" | "document";
          url: string;
          downloadUrl?: string;
          optimizedUrl?: string;
          fileName?: string;
          mime?: string;
          duration?: number;
        };
      }>({
        taskId: session.taskId,
        kind: payload.kind,
        blob: uploadBlob,
        mime: uploadMime,
        fileName: payload.fileName,
        duration: payload.duration,
        clientUploadId: payload.uploadId,
        onProgress: noteProgress,
      });
      if (!res.ok || !res.data?.attachment) {
        // 409: the task was stopped from the admin side mid-upload. The
        // server saved nothing — switch to the ended task instead of
        // offering a retry that cannot succeed.
        if (res.status === 409) {
          await handleRemoteEnd(session.taskId);
          return null;
        }
        setMediaTracks((prev) => ({ ...prev, [trackKey]: { ...prev[trackKey], phase: "failed" } }));
        setError(res.error ?? t("uploadFailed"));
        return null;
      }
      setMediaTracks((prev) => ({
        ...prev,
        [trackKey]: { ...prev[trackKey], loaded: prev[trackKey].total, phase: "done" },
      }));
      const saved: Attachment = {
        id: res.data.attachment.id,
        kind: res.data.attachment.kind,
        url: res.data.attachment.url,
        downloadUrl: res.data.attachment.downloadUrl,
        optimizedUrl: res.data.attachment.optimizedUrl,
        fileName: res.data.attachment.fileName,
        mime: res.data.attachment.mime,
        duration: res.data.attachment.duration,
        poster: payload.poster,
      };
      setAttachments((prev) => [...prev, saved]);
      return saved;
    },
    [session, t, handleRemoteEnd],
  );

  const handleDeleteAttachment = useCallback(
    async (id: string, kind?: Attachment["kind"]) => {
      // Audio rows live in audio_logs, photos/videos in attachments —
      // delete from the right table, then update state once.
      if (kind === "audio") {
        await deleteAudioLog(Number(id));
        setAudio((prev) => prev.filter((a) => a.id !== id));
      } else {
        await deleteAttachment(Number(id));
        setAttachments((prev) => prev.filter((a) => a.id !== id));
      }
    },
    [],
  );

  // ---- Audio upload/transcription queue -------------------------------
  // Finished recordings are enqueued instantly and processed ONE AT A
  // TIME in the background (sequential → no server overload). The
  // recorder never touches the queue: stopping a clip simply hands the
  // blob over, so the next recording can start immediately.
  type QueueItem = {
    seq: number; // recording sequence number within the task
    blob: Blob;
    duration: number;
    taskId: number;
    status: "queued" | "uploading" | "processing" | "completed" | "failed";
    error?: string;
    attempts: number;
    /** Real upload byte progress for the End button pill. */
    loaded: number;
    total: number;
    /**
     * The client upload id sent with every attempt: the server stores it
     * on the row, so a retry after a lost response never duplicates the
     * recording. A persisted pending item is removed from the device once
     * the server confirms the row.
     */
    uploadId: string;
    /** True when this clip was rebuilt from persisted chunks (S3b). */
    recovered?: boolean;
  };
  const [audioQueue, setAudioQueue] = useState<QueueItem[]>([]);
  const queueRef = useRef<QueueItem[]>([]);
  const seqRef = useRef(0);
  const workerBusyRef = useRef(false);

  const setQueueItem = useCallback((seq: number, patch: Partial<QueueItem>) => {
    setAudioQueue((prev) => {
      const next = prev.map((q) => (q.seq === seq ? { ...q, ...patch } : q));
      queueRef.current = next;
      return next;
    });
  }, []);

  const enqueueAudio = useCallback(
    (blob: Blob, duration: number, uploadId?: string, recovered?: boolean) => {
      if (!session || session.status !== "active") return;
      const seq = ++seqRef.current;
      const item: QueueItem = {
        seq,
        blob,
        duration,
        taskId: session.taskId,
        status: "queued",
        attempts: 0,
        loaded: 0,
        total: Math.max(1, blob.size),
        uploadId: uploadId ?? `mem-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
        recovered,
      };
      setAudioQueue((prev) => {
        const next = [...prev, item];
        queueRef.current = next;
        return next;
      });
      void drainQueue();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [session?.taskId],
  );

  /** Processes queued clips sequentially: translate → upload → attach. */
  const drainQueue = useCallback(async () => {
    if (workerBusyRef.current) return;
    workerBusyRef.current = true;
    try {
      for (;;) {
        const next = queueRef.current.find((q) => q.status === "queued");
        if (!next) break;
        setQueueItem(next.seq, { status: "uploading" });
        try {
          // 1. Transcription/translation (server-side AI pipeline).
          const fd = new FormData();
          fd.append("audio", next.blob, `audio-${next.seq}.${extensionFor("audio", next.blob.type) ?? "webm"}`);
          fd.append("taskId", String(next.taskId));
          let translations = { raw: "", english: "", arabic: "" };
          try {
            const tres = await fetch("/api/translate", { method: "POST", body: fd });
            const tbody = (await tres.json().catch(() => null)) as
              | { raw?: string; english?: string; arabic?: string; error?: string }
              | null;
            if (tres.ok && tbody && !tbody.error) {
              translations = {
                raw: tbody.raw ?? "",
                english: tbody.english ?? "",
                arabic: tbody.arabic ?? "",
              };
            }
          } catch {
            /* transcripts stay empty — audio is still saved below */
          }

          setQueueItem(next.seq, { status: "uploading" });
          // 2. Upload + register the audio log (idempotent per upload id).
          // The recording keeps its real recorded type (webm/opus, or
          // mp4/aac on iOS) end to end.
          const res = await uploadMedia<{
            audio: { id: string; url: string; downloadUrl?: string; mime?: string; duration: number };
          }>({
            taskId: next.taskId,
            kind: "audio",
            blob: next.blob,
            duration: next.duration,
            clientUploadId: next.uploadId,
            onProgress: (percent) => {
              setQueueItem(next.seq, {
                loaded: Math.round((percent / 100) * next.total),
              });
            },
          });
          if (!res.ok || !res.data?.audio) {
            if (res.status === 409) {
              // The task was stopped from the admin side: nothing more can
              // be saved under it, so the rest of the queue is dropped.
              // The pending item STAYS on the device (never silently
              // discarded); the recovery banner offers Upload/Discard.
              await handleRemoteEnd(next.taskId);
              return;
            }
            throw new Error(res.error ?? "upload failed");
          }
          // The server has the row: the persisted copy is no longer needed.
          void removePendingItem(next.uploadId).catch(() => undefined);
          const saved: Attachment = {
            id: res.data.audio.id,
            kind: "audio",
            url: res.data.audio.url,
            downloadUrl: res.data.audio.downloadUrl,
            mime: res.data.audio.mime,
            duration: res.data.audio.duration,
          };
          setAudio((prev) => [...prev, saved]);

          // 3. Attach the finished transcripts to the saved log.
          setQueueItem(next.seq, { status: "processing" });
          if (translations.raw || translations.english || translations.arabic) {
            await fetch("/api/audio/transcripts", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                audioLogId: Number(saved.id),
                raw: translations.raw,
                en: translations.english,
                ar: translations.arabic,
              }),
            });
          }
          setQueueItem(next.seq, { status: "completed", loaded: next.total });
        } catch (e) {
          // Keep the blob; the clip can be retried from the UI.
          setQueueItem(next.seq, {
            status: "failed",
            error: e instanceof Error ? e.message.slice(0, 120) : "Upload failed",
          });
        }
      }
    } finally {
      workerBusyRef.current = false;
    }
  }, [setQueueItem, handleRemoteEnd]);

  const retryQueued = useCallback(
    (seq: number) => {
      setQueueItem(seq, { status: "queued", error: undefined, loaded: 0 });
      void drainQueue();
    },
    [drainQueue, setQueueItem],
  );

  /**
   * Every camera screen is opened through here, so the custom camera
   * permission dialog comes first and the browser's native prompt only
   * follows the user's tap on "Allow Camera". CameraPermission reads the
   * stored permission: already granted → straight to the screen.
   */
  function openCameraOverlay(target: "selfie" | "attachments") {
    if (cameraGate) return;
    setCameraGate(target);
  }

  /**
   * "Yes, End Task" → the custom location-permission dialog, then the end
   * API. Ending the member's OWN running task is authorised by the open
   * session (created by face+PIN at check-in and re-validated server-side
   * on every request) — it must NOT restart the initial face+PIN flow.
   * The server still validates ownership and single completion; the
   * location fix remains a required part of the workflow.
   */
  function handleEndTask() {
    if (!session || ending) return;
    setEndError(null);
    setEnding(true);
    endProgress.start();
    setOverlay("none");
    setEndVerification(null);
    setEndLocationPrompt(true);
  }

  const activeSession = session && session.status === "active" ? session : null;
  const completedSession = session && session.status === "completed" ? session : null;

  /**
   * Combined media upload progress for the End button pill: photos and
   * videos (mediaTracks) PLUS audio clips (audioQueue) — summed bytes
   * uploaded ÷ summed bytes required across ALL task media. Ready only
   * when every track finished; any failed track blocks ending.
   */
  const mediaProgress = (() => {
    const tracks: MediaTrack[] = [
      ...Object.values(mediaTracks),
      ...audioQueue.map((q) => ({
        total: q.total,
        loaded: q.status === "completed" ? q.total : q.loaded,
        phase:
          q.status === "completed"
            ? ("done" as const)
            : q.status === "failed"
              ? ("failed" as const)
              : q.status === "processing"
                ? ("processing" as const)
                : q.status === "queued"
                  ? ("queued" as const)
                  : ("uploading" as const),
      })),
    ];
    if (tracks.length === 0) return { percent: 1, ready: true, failed: false };
    const total = tracks.reduce((sum, tr) => sum + tr.total, 0);
    const uploaded = tracks.reduce(
      (sum, tr) => sum + (tr.phase === "done" ? tr.total : tr.loaded),
      0,
    );
    return {
      percent: total > 0 ? uploaded / total : 0,
      ready: tracks.every((tr) => tr.phase === "done"),
      failed: tracks.some((tr) => tr.phase === "failed"),
    };
  })();

  /**
   * How long the completed view stays before returning to the day's
   * tickets (Part 11: Back to my tasks). Derived from the task's own end
   * time, so it works identically after completion, refresh, or coming
   * back to the screen later.
   */
  const backToListAt = completedSession
    ? new Date(completedSession.endedAt ?? "").getTime() + LOGOUT_AFTER_COMPLETE_MS
    : null;
  const signOutIn = backToListAt ? Math.max(0, Math.ceil((backToListAt - now) / 1000)) : null;

  // Fires the automatic return to the welcome screen the moment the
  // 30-second window expires (the session cookie stays; no sign-out).
  useEffect(() => {
    if (backToListAt !== null && now >= backToListAt) {
      void backToTasks();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [now, backToListAt]);

  /**
   * Connectivity heartbeat: fires once when the active task mounts or is
   * restored, then every 30s. Fire-and-forget — failures are expected
   * (being offline is exactly what the server detects from the gaps) and
   * the task timer is independent of connectivity. A network-level
   * failure also signals the staff-facing Connection Lost popup. A 409
   * means the server no longer runs this task (stopped by the
   * Superadmin): the screen follows at once instead of waiting for the
   * staff member's next action.
   */
  const activeTaskId = activeSession?.taskId ?? null;
  const connection = useConnectionMonitor(Boolean(activeSession));
  const { signalNetworkFailure } = connection;
  useEffect(() => {
    if (activeTaskId === null) return;
    const beat = () => {
      fetch(`/api/tasks/${activeTaskId}/heartbeat`, { method: "POST" })
        .then((res) => {
          if (res.status === 409) void handleRemoteEnd(activeTaskId);
        })
        .catch(() => {
          // Network-level failure (fetch rejects): the FARIS server is
          // unreachable — show the popup. HTTP error responses mean the
          // server was reached and do NOT count.
          signalNetworkFailure();
        });
    };
    beat();
    const id = setInterval(beat, HEARTBEAT_INTERVAL_MS);
    return () => {
      clearInterval(id);
    };
  }, [activeTaskId, signalNetworkFailure, handleRemoteEnd]);

  /**
   * Recording recovery (S3b): recordings persisted on the device for the
   * task on screen are rebuilt once per task and uploaded exactly once —
   * the upload id of the pending item is the server's dedup key, so a
   * reload can never create a second row. Runs when the active screen is
   * shown; the recovered takes join the normal upload queue.
   */
  useEffect(() => {
    if (activeTaskId === null || recoveredTaskRef.current === activeTaskId) return;
    recoveredTaskRef.current = activeTaskId;
    void (async () => {
      try {
        const probe = await probePendingStorage();
        if (!probe.available) {
          setProtectionWarnings((prev) => [...prev, "storage_unavailable"]);
          return;
        }
        // Incomplete recordings (no completion marker — e.g. a reload
        // during recording) become pending items named "-recovered".
        const recordings = await listRecordings(activeTaskId);
        for (const meta of recordings) {
          await materializeRecording(meta.recordingId, "audio").catch(() => undefined);
        }
        const items = await listPendingItems(activeTaskId);
        const alreadyQueued = new Set(queueRef.current.map((q) => q.uploadId));
        const fresh = items.filter((it) => !alreadyQueued.has(it.uploadId));
        if (fresh.length > 0) {
          setRecoveredItems((prev) => [...prev, ...fresh.filter((it) => it.recovered)]);
          for (const it of fresh) {
            const record = await getPendingItem(it.uploadId);
            if (!record) continue;
            enqueueAudio(record.blob, record.durationSec ?? 0, it.uploadId, it.recovered);
          }
        }
      } catch {
        setProtectionWarnings((prev) => [...prev, "storage_unavailable"]);
      }
    })();
  }, [activeTaskId, enqueueAudio]);

  /** Explicit Discard of the device-side copies (never done silently). */
  const discardRecovered = useCallback(() => {
    const taskId = activeTaskId;
    if (taskId == null) return;
    void (async () => {
      try {
        for (const it of await listPendingItems(taskId)) {
          await removePendingItem(it.uploadId).catch(() => undefined);
        }
      } catch {
        /* storage unavailable — the banner can be dismissed regardless */
      }
      setRecoveredItems([]);
    })();
  }, [activeTaskId]);

  if (!booted) {
    return (
      <main className="flex min-h-dvh items-center justify-center bg-[#F4F5FB]">
        <Loader2 className="h-7 w-7 animate-spin text-[#1C2030]/50" />
      </main>
    );
  }

  const elapsedSeconds = activeSession
    ? Math.max(0, Math.round((now - new Date(activeSession.startedAt).getTime()) / 1000))
    : (completedSession?.finalSeconds ?? 0);


  return (
    <main
      className={`relative min-h-dvh w-full overflow-x-hidden overflow-y-auto ${
        phase === "list" ? "bg-[#F4F5FB]" : "bg-gradient-to-br from-bg-start to-bg-end"
      }`}
    >
      {phase !== "list" && <Waves />}

      <div
        className="relative z-10 mx-auto flex min-h-dvh w-full max-w-[440px] flex-col items-center"
        // Standalone iOS: keep content clear of the home indicator.
        style={{ paddingBottom: "calc(32px + env(safe-area-inset-bottom))" }}
      >
        {/* Utility bar — an in-flow row (never absolutely positioned), so it
            can neither overlap nor be overlapped by the content below.
            Start side: language, Back (task details) and PWA install.
            End side (task list only): one grouped capsule with the
            notification history bell, notification settings, change PIN
            and sign out. All targets are 44px, all icons 20px. Flex order
            follows the document direction, so RTL mirrors automatically
            (never use row-reverse here). The top padding carries the
            iOS safe-area inset. */}
        <div
          className="flex w-full items-center justify-between gap-[8px] px-[12px]"
          style={{ paddingTop: "calc(12px + env(safe-area-inset-top))" }}
        >
          <div className="flex items-center gap-[6px]">
            <Tooltip label={t("selectLanguage")}>
              <button
                type="button"
                aria-label={t("selectLanguage")}
                onClick={() => setOverlay("language")}
                className="flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-full border border-[#E4E6F0] bg-white text-charcoal shadow-[0_1px_2px_rgba(30,41,82,0.06)] transition active:scale-95"
              >
                <Globe className="h-[20px] w-[20px]" strokeWidth={2} />
              </button>
            </Tooltip>
            {phase === "ticket" && (
              <button
                type="button"
                aria-label={t("back")}
                onClick={() => {
                  // Show the list now, and drop the history entry the details
                  // pushed so the system Back does not step through it again.
                  setFlowError(null);
                  setSelectedTicket(null);
                  setPhase("list");
                  popTicketEntry();
                }}
                className="flex h-[44px] items-center gap-[4px] rounded-full border border-[#E4E6F0] bg-white ps-[10px] pe-[14px] text-[14px] font-semibold text-charcoal shadow-[0_1px_2px_rgba(30,41,82,0.06)] transition active:scale-95"
              >
                <svg
                  viewBox="0 0 24 24"
                  className="h-[18px] w-[18px]"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                  style={{ transform: rtl ? "none" : "rotate(180deg)" }}
                >
                  <path d="M9 6l6 6-6 6" />
                </svg>
                {t("back")}
              </button>
            )}
            <PwaInstallButton />
          </div>
          {phase === "list" && (
            <div className="flex items-center gap-[2px] rounded-full border border-[#E4E6F0] bg-white p-[3px] shadow-[0_1px_2px_rgba(30,41,82,0.06)]">
              <BellButton
                unread={unread}
                onClick={() => {
                  setNotifOpen(true);
                  void fetchNotifications(true);
                }}
              />
              <Tooltip label={t("notifSettingsTitle")}>
                <button
                  type="button"
                  aria-label={t("notifSettingsTitle")}
                  data-testid="notification-settings"
                  onClick={() => {
                    setPushError(null);
                    setPushSettingsOpen(true);
                    // Warm the VAPID key + service worker (no prompt, no
                    // subscription) so the toggle tap can subscribe at once.
                    void prepareSubscribe();
                  }}
                  className="relative flex h-[44px] w-[44px] items-center justify-center rounded-full text-charcoal transition active:bg-charcoal/10"
                >
                  <Settings className="h-[20px] w-[20px]" strokeWidth={2} />
                  {pushState === "enabled" && (
                    <span className="absolute end-[9px] top-[9px] h-[8px] w-[8px] rounded-full bg-[#1A8F36] ring-2 ring-white" aria-hidden="true" />
                  )}
                </button>
              </Tooltip>
              <Tooltip label={t("changePin")}>
                <button
                  type="button"
                  aria-label={t("changePin")}
                  onClick={() => setShowChangePin(true)}
                  className="flex h-[44px] w-[44px] items-center justify-center rounded-full text-charcoal transition active:bg-charcoal/10"
                >
                  <KeyRound className="h-[20px] w-[20px]" strokeWidth={2} />
                </button>
              </Tooltip>
              <Tooltip label={t("signOut")}>
                <button
                  type="button"
                  aria-label={t("signOut")}
                  onClick={() => void signOutFromList()}
                  className="flex h-[44px] w-[44px] items-center justify-center rounded-full text-charcoal transition active:bg-charcoal/10"
                >
                  <LogOut className="rtl-flip h-[20px] w-[20px]" strokeWidth={2} />
                </button>
              </Tooltip>
            </div>
          )}
        </div>

        {/* Signed-out home: Check In is the only primary action (Part 9). */}
        {phase === "idle" && (
          <>
            <button
              type="button"
              aria-label={t("checkIn")}
              onClick={() => {
                setError(null);
                setFlowError(null);
                setEndedByAdminNotice(false);
                setVerifyPurpose("check_in");
                setPinToken(null);
                setPinFlow({ purpose: "check_in", taskId: null });
                setOverlay("pin");
              }}
              className="action-circle animate-glow mt-[24px] h-[min(254px,66vw)] w-[min(254px,66vw)] bg-[linear-gradient(180deg,#2BD248_0%,#029220_100%)]"
            >
              {/* Circle-safe label zone: 74% chord keeps a comfortable
                  margin from the round edge in every language. */}
              <span className="circle-label-safe flex -translate-y-[8px] flex-col items-center">
                <svg
                  viewBox="0 0 24 24"
                  className="-ml-1 h-[53px] w-[53px] fill-white"
                  aria-hidden="true"
                >
                  {/* Check mark — this is the Check In step. */}
                  <path
                    d="M5 13l4 4 10-11"
                    fill="none"
                    stroke="white"
                    strokeWidth="3"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                <FitText
                  max={42}
                  min={18}
                  nowrap
                  className="mt-[18px] max-w-[74%] text-center font-bold leading-none tracking-[-0.02em]"
                >
                  {t("checkIn")}
                </FitText>
              </span>
            </button>
          </>
        )}

        {/* Welcome screen: the day's tickets (server state) and Sign out.
            Selecting a card navigates to its details screen — the list
            itself never starts anything. */}
        {phase === "list" && view && (
          <>
            <TaskListScreen
              data={view}
              selectedTicketId={null}
              refreshing={listRefreshing}
              inspections={inspections}
              onOpenInspection={(k) => {
                markInAppNavigation();
                router.push(`/staff/inspection/${k.id}`);
              }}
              onSelect={(k) => {
                setError(null);
                setFlowError(null);
                setEndedByAdminNotice(false);
                setSelectedTicket(k);
                setPhase("ticket");
                pushTicketEntry(k.id);
              }}
            />
          </>
        )}

        {/* SCREEN 2 — Selected task details: the ticket number prominently,
            the six task details (Issue, Building, Floor, Apartment, Caller Name and Phone), schedule and status, a Back control to the
            day's tickets, and the existing large green Start circle. The
            face + location verification and the start API run exactly as
            before when Start is pressed. */}
        {phase === "ticket" && selectedTicket && view && (
          <div
            data-testid="ticket-details"
            className="w-full px-5"
            style={{ paddingTop: "20px" }}
          >
            <div className="text-center">
              <p className="anywhere text-[clamp(16px,4.6vw,19px)] font-semibold leading-snug text-charcoal/70">
                {t(greetingKeyFor(view.greeting))}{rtl ? "\u060C" : ","}
              </p>
              <h1 className="anywhere mt-[2px] break-words text-[clamp(22px,6.8vw,28px)] font-bold leading-[1.2] tracking-[-0.015em] text-charcoal [text-wrap:balance]">
                {view.user.name}
              </h1>
              <p className="mt-[4px] flex items-center justify-center gap-[6px] text-[13px] font-semibold text-charcoal/55">
                <CalendarClock className="h-[14px] w-[14px]" />
                {t("myTasks")}
                {listRefreshing && <Loader2 className="h-[13px] w-[13px] animate-spin text-charcoal/40" />}
              </p>
            </div>

            <div className="mt-[16px] rounded-[24px] border-2 border-[#029220] bg-white px-[16px] py-[15px] shadow-[0_10px_28px_rgba(2,146,32,0.14)]">
              <div className="flex items-center justify-between gap-[8px]">
                <FitText max={30} min={16} nowrap className="font-bold tracking-[-0.01em] text-charcoal">
                  {`${t("taskLabel")} \u2066#${selectedTicket.seq}\u2069`}
                </FitText>
                <span
                  className={`shrink-0 rounded-full px-[10px] py-[3px] text-[11px] font-bold ${
                    STATUS_STYLE[selectedTicket.status] ?? STATUS_STYLE.scheduled
                  }`}
                >
                  {t(STATUS_KEY[selectedTicket.status] ?? "statusScheduled")}
                </span>
              </div>
              <TicketFullDetails ticket={selectedTicket} />
              <p className="mt-[10px] flex items-center gap-[6px] text-[13px] font-semibold tabular-nums text-charcoal/60">
                <CalendarClock className="h-[14px] w-[14px]" />
                <span>
                  <bdi dir="ltr">{selectedTicket.scheduledDate}</bdi>
                  {" · "}
                  <bdi dir={rtl ? "rtl" : "ltr"}>
                    {ticketClock(selectedTicket.scheduledStart, lang)} – {ticketClock(selectedTicket.scheduledEnd, lang)}
                  </bdi>
                </span>
              </p>
            </div>

            {/* The existing large green Start circle, labelled with the
                selected ticket's number. Pressing it runs the SAME second
                face verification, location capture and ticket-start API
                as before. */}
            <button
              type="button"
              aria-label={`${t("start")} #${selectedTicket.seq}`}
              disabled={busy || signingOut}
              onClick={() => {
                setError(null);
                setFlowError(null);
                setVerifyPurpose("task_start");
                setPinToken(null);
                setPinFlow({ purpose: "task_start", taskId: selectedTicket?.id ?? null });
                setOverlay("pin");
              }}
              className="action-circle animate-glow mx-auto mt-[30px] mb-[28px] block h-[min(254px,66vw)] w-[min(254px,66vw)] bg-[linear-gradient(180deg,#2BD248_0%,#029220_100%)] disabled:opacity-70"
            >
              <span className="circle-label-safe flex -translate-y-[8px] flex-col items-center">
                <svg
                  viewBox="0 0 24 24"
                  className="-ml-1 h-[53px] w-[53px] fill-white"
                  aria-hidden="true"
                >
                  <path d="M8 5.5 L19 12 L8 18.5 Z" />
                </svg>
                <FitText
                  max={42}
                  min={18}
                  nowrap
                  className="mt-[18px] max-w-[74%] text-center font-bold leading-none tracking-[-0.02em]"
                >
                  {busy ? t("saving") : `${t("start")} \u2066#${selectedTicket.seq}\u2069`}
                </FitText>
              </span>
            </button>
          </div>
        )}

        {/* Why the last Check In or Start was refused (expired verification,
            a changed ticket, a running task), or that the previous task was
            stopped by an administrator while this device was away. Cleared
            by the next tap. */}
        {(phase === "idle" || phase === "list" || phase === "ticket") &&
        (flowError || endedByAdminNotice) && (
          <p
            role="alert"
            dir="auto"
            className="animate-fade-in mt-[22px] max-w-[88vw] rounded-[14px] border border-[#F3C2C2] bg-[#FDEEEE] px-[16px] py-[10px] text-center text-[15px] font-semibold leading-snug text-[#B42318]"
          >
            {flowError ? t(flowError) : t("taskEndedByAdmin")}
          </p>
        )}

        {/* Active session */}
        {activeSession && (
          <>
            <div
              className="animate-rise-in max-w-[88vw] px-4 text-center"
              style={{ marginTop: "8px" }}
            >
              <p className="anywhere text-[clamp(16px,4.6vw,19px)] font-semibold leading-snug text-charcoal/70">
                {t(greetingKey())}{rtl ? "\u060C" : ","}
              </p>
              <h1 className="anywhere mt-[2px] break-words text-[clamp(22px,6.8vw,28px)] font-bold leading-[1.2] tracking-[-0.015em] text-charcoal [text-wrap:balance]">
                {activeSession.userName}
              </h1>
            </div>

              <div className="task-timer-pill mt-[18px] border-2 border-[#26C940] bg-[#DFFDDE] shadow-[0_12px_30px_rgba(0,160,60,0.25)]">
              <svg
                viewBox="0 0 24 24"
                className="task-timer-icon text-[#1E9E33]"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
              >
                <circle cx="12" cy="13" r="8" />
                <path d="M12 9v4l2.5 2.5" />
                <path d="M9 2h6" />
                <path d="M18.5 5.5l1.5-1.5" />
              </svg>
              <span className="task-timer-divider bg-[#26C940]/70" aria-hidden="true" />
              <span
                className="task-timer-value text-[#0A6E17]"
                role="timer"
                aria-label={t("a11ySessionTime")}
              >
                {fmtHMS(elapsedSeconds)}
              </span>
            </div>

            {/* S2/C4 warnings: the device cannot protect recordings. */}
            {reauthNeeded && (
              <p
                role="status"
                className="animate-fade-in mt-[16px] max-w-[88vw] rounded-[14px] border border-[#F3DFAE] bg-[#FDF6E3] px-[16px] py-[10px] text-center text-[14px] font-semibold leading-snug text-[#8A6308]"
              >
                {t("sessionExpired")}
              </p>
            )}
            {protectionWarnings.length > 0 && (
              <p
                role="status"
                className="animate-fade-in mt-[16px] max-w-[88vw] rounded-[14px] border border-[#F3DFAE] bg-[#FDF6E3] px-[16px] py-[10px] text-center text-[14px] font-semibold leading-snug text-[#8A6308]"
              >
                {protectionWarnings.includes("low_space") ? t("lowSpace") : t("storageUnavailable")}
              </p>
            )}

            {/* Recovered captures waiting for their server row (never
                discarded silently — C4): count + explicit Discard. */}
            {recoveredItems.length > 0 && (
              <div className="animate-fade-in mt-[12px] flex max-w-[88vw] flex-col items-center gap-[6px]">
                <p className="rounded-[14px] border border-[#E4E6F0] bg-white px-[16px] py-[10px] text-center text-[14px] font-semibold leading-snug text-charcoal/70">
                  {`${t("uploadPending")} (${recoveredItems.length}) · ${t("recoveredPartial")}`}
                </p>
                <button
                  type="button"
                  onClick={discardRecovered}
                  className="rounded-full border border-[#E7E9F1] bg-white/90 px-[14px] py-[6px] text-[13px] font-semibold text-accent transition active:scale-95"
                >
                  {t("discardPending")}
                </button>
              </div>
            )}

            <div className="mt-[18px] w-[min(330px,90vw)] rounded-[24px] bg-white p-[16px] shadow-[0_10px_28px_rgba(30,41,82,0.10)]">
              <button
                type="button"
                onClick={() => setOverlay("review")}
                aria-label={t("a11yReviewAttachments")}
                className="-my-[6px] flex min-h-[44px] w-full items-center justify-between"
              >
                <FitText max={21} min={13} nowrap className="font-bold tracking-[-0.01em] text-charcoal">
                  {`${t("attachments")} (${attachments.length + audio.length})`}
                </FitText>
                <span className="text-[24px] font-bold leading-none text-charcoal">›</span>
              </button>
              <div className="mt-[12px] flex gap-[10px] overflow-x-auto pb-[2px]">
                {attachments.map((a) =>
                  a.kind === "photo" ? (
                    <Tooltip label={t("a11yPreviewPhoto")}>
                      <button
                        key={a.id}
                        type="button"
                        aria-label={t("a11yPreviewPhoto")}
                        onClick={() => openViewer(attachments, a.id)}
                        className="relative h-[72px] w-[72px] shrink-0 overflow-hidden rounded-[14px] bg-[#EDF0F8]"
                      >
                        <img src={a.optimizedUrl ?? a.url} alt={t("a11yPhoto")} className="h-full w-full object-cover" />
                      </button>
                    </Tooltip>
                  ) : (
                    <Tooltip label={t("a11yPreviewVideo")}>
                      <button
                        key={a.id}
                        type="button"
                        aria-label={t("a11yPreviewVideo")}
                        onClick={() => openViewer(attachments, a.id)}
                        className="relative h-[72px] w-[72px] shrink-0 overflow-hidden rounded-[14px] bg-[#EDF0F8]"
                      >
                        {a.poster ? (
                          <img src={a.poster} alt={t("a11yVideo")} className="h-full w-full object-cover" />
                        ) : null}
                        <span className="absolute inset-0 flex items-center justify-center bg-black/25">
                          <Play className="h-[22px] w-[22px] fill-white text-white" />
                        </span>
                        <span className="absolute inset-x-[6px] bottom-[5px] rounded-full bg-black/60 px-[6px] py-[2px] text-center text-[10px] font-semibold tabular-nums text-white">
                          {fmtHMS(a.duration ?? 0)}
                        </span>
                      </button>
                    </Tooltip>
                  ),
                )}
                {audio.map((a) => (
                  <Tooltip label={t("a11yPreviewAudio")}>
                    <button
                      key={a.id}
                      type="button"
                      aria-label={t("a11yPreviewAudio")}
                      onClick={() => openViewer(audio, a.id)}
                      className="flex h-[72px] w-[72px] shrink-0 flex-col items-center justify-center gap-[4px] rounded-[14px] border border-[#C9BEE8] bg-[#EFEAFB] transition active:scale-95"
                    >
                      <svg viewBox="0 0 40 20" className="h-[22px] w-[30px]" aria-hidden="true">
                        {[3, 8, 13, 18, 23, 28, 33, 37].map((x, i) => (
                          <line
                            key={x}
                            x1={x}
                            x2={x}
                            y1={i % 2 === 0 ? 4 : 2}
                            y2={i % 2 === 0 ? 16 : 18}
                            stroke="#111114"
                            strokeWidth="2.4"
                            strokeLinecap="round"
                          />
                        ))}
                      </svg>
                      <span className="text-[11px] font-semibold tabular-nums text-[#111114]">
                        {fmtMMSS(a.duration ?? 0)}
                      </span>
                    </button>
                  </Tooltip>
                ))}
                <button
                  type="button"
                  onClick={() => openCameraOverlay("attachments")}
                  className="flex h-[72px] w-[72px] shrink-0 flex-col items-center justify-center gap-[4px] rounded-[14px] border border-[#E4E8F2] bg-white shadow-[0_2px_8px_rgba(30,41,82,0.06)] transition active:scale-95"
                >
                  <Camera className="h-[22px] w-[22px] text-charcoal" strokeWidth={1.8} />
                  <FitText max={12} min={9} maxLines={2} className="text-center font-bold leading-tight text-charcoal">
                    {t("addMore")}
                  </FitText>
                </button>
              </div>
            </div>

            {audioRecording ? (
              <AudioRecorderGate
                onSaveCapture={(p) => enqueueAudio(p.blob, p.duration, p.uploadId)}
                onDone={() => setAudioRecording(false)}
                taskId={activeSession.taskId}
                onProtection={(warnings) => setProtectionWarnings(warnings)}
              />
            ) : (
              <button
                type="button"
                aria-label={t("record")}
                onClick={() => setAudioRecording(true)}
                className="action-circle mt-[28px] h-[min(237px,61vw,27dvh)] w-[min(237px,61vw,27dvh)] bg-[linear-gradient(180deg,#018FFD_0%,#015DE9_100%)] shadow-[0_22px_50px_rgba(1,93,233,0.42)]"
              >
                <span className="circle-label-safe flex -translate-y-[12px] flex-col items-center">
                  <svg
                    viewBox="0 0 24 24"
                    className="h-[72px] w-[72px]"
                    fill="none"
                    stroke="white"
                    strokeWidth="2"
                    strokeLinecap="round"
                    aria-hidden="true"
                  >
                    <rect x="9" y="2" width="6" height="12" rx="3" fill="white" />
                    <path d="M19 10v1a7 7 0 0 1-14 0v-1" />
                    <line x1="12" y1="18" x2="12" y2="21.5" />
                    <line x1="8" y1="21.5" x2="16" y2="21.5" />
                  </svg>
                  <FitText
                    max={33}
                    min={15}
                    nowrap
                    className="mt-[13px] max-w-[74%] text-center font-bold leading-none tracking-[-0.02em]"
                  >
                    {t("record")}
                  </FitText>
                </span>
              </button>
            )}

            {/* End Task — final action, below the Record button. A light
                translucent-red pill; a dark-red layer fills it from the
                left edge with the task's COMBINED real upload progress
                (audio + photos + videos). Text/icon letters turn white
                only where the dark fill passes underneath them (a clipped
                white copy, per the reference design). Disabled until every
                file has finished uploading; failed clips keep their audio
                and offer a retry. While the end request is in flight this
                same pill is the progress indicator. */}
            <EndTaskButton
              mediaPercent={mediaProgress.percent}
              ready={mediaProgress.ready}
              failed={mediaProgress.failed}
              ending={ending}
              progress={endProgress}
              onOpen={() => setOverlay("end")}
            />

            {/* Retry control for a failed audio clip upload — the clip
                itself is kept; the End button stays blocked until the
                retry succeeds. */}
            {audioQueue.some((q) => q.status === "failed") && (
              <div className="mt-[10px] flex flex-col items-center gap-[6px]">
                {audioQueue
                  .filter((q) => q.status === "failed")
                  .map((q) => (
                    <button
                      key={q.seq}
                      type="button"
                      onClick={() => retryQueued(q.seq)}
                      className="rounded-full border border-[#E7E9F1] bg-white/90 px-[14px] py-[6px] text-[13px] font-semibold text-accent transition active:scale-95"
                    >
                      {`${t("locRetry")} · ${q.error ?? t("uploadFailed")}`}
                    </button>
                  ))}
              </div>
            )}
          </>
        )}

        {/* Completed session */}
        {completedSession && (
          <>
            <div
              className="animate-rise-in max-w-[88vw] px-4 text-center"
              style={{ marginTop: "8px" }}
            >
              <p className="anywhere text-[clamp(16px,4.6vw,19px)] font-semibold leading-snug text-charcoal/70">
                {t(greetingKey())}{rtl ? "\u060C" : ","}
              </p>
              <h1 className="anywhere mt-[2px] break-words text-[clamp(22px,6.8vw,28px)] font-bold leading-[1.2] tracking-[-0.015em] text-charcoal [text-wrap:balance]">
                {completedSession.userName}
              </h1>
            </div>

            <div className="task-timer-pill mt-[18px] border-2 border-[#26C940] bg-[#DFFDDE] shadow-[0_12px_30px_rgba(0,160,60,0.25)]">
              <svg
                viewBox="0 0 24 24"
                className="task-timer-icon text-[#1E9E33]"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
              >
                <circle cx="12" cy="13" r="8" />
                <path d="M12 9v4l2.5 2.5" />
                <path d="M9 2h6" />
              </svg>
              <span className="task-timer-divider bg-[#26C940]/70" aria-hidden="true" />
              <span
                className="task-timer-value text-[#0A6E17]"
                role="timer"
                aria-label={t("a11yFinalTime")}
              >
                {fmtHMS(completedSession.finalSeconds ?? 0)}
              </span>
            </div>

            <div className="mt-[18px] w-[min(330px,90vw)] rounded-[24px] bg-white p-[16px] shadow-[0_10px_28px_rgba(30,41,82,0.10)]">
              <button
                type="button"
                onClick={() => setOverlay("review")}
                aria-label={t("a11yReviewAttachments")}
                className="-my-[6px] flex min-h-[44px] w-full items-center justify-between"
              >
                <FitText max={21} min={13} nowrap className="font-bold tracking-[-0.01em] text-charcoal">
                  {`${t("attachments")} (${attachments.length + audio.length})`}
                </FitText>
                <span className="text-[24px] font-bold leading-none text-charcoal">›</span>
              </button>
              <div className="mt-[12px] flex gap-[10px] overflow-x-auto pb-[2px]">
                {attachments.map((a) =>
                  a.kind === "photo" ? (
                    <img
                      key={a.id}
                      src={a.optimizedUrl ?? a.url}
                      alt={t("a11yPhoto")}
                      className="h-[72px] w-[72px] shrink-0 rounded-[14px] border border-[#E4E8F2] object-cover"
                    />
                  ) : (
                    <span
                      key={a.id}
                      className="relative flex h-[72px] w-[72px] shrink-0 items-center justify-center overflow-hidden rounded-[14px] border border-[#E4E8F2] bg-[#EDF0F8]"
                    >
                      {a.poster ? (
                        <img src={a.poster} alt={t("a11yVideo")} className="h-full w-full object-cover" />
                      ) : null}
                      <span className="absolute inset-0 flex items-center justify-center bg-black/25">
                        <Play className="h-[20px] w-[20px] fill-white text-white" />
                      </span>
                    </span>
                  ),
                )}
                {audio.map((a) => (
                  <span
                    key={a.id}
                    className="flex h-[72px] w-[72px] shrink-0 flex-col items-center justify-center gap-[4px] rounded-[14px] border border-[#C9BEE8] bg-[#EFEAFB]"
                  >
                    <svg viewBox="0 0 40 20" className="h-[22px] w-[30px]" aria-hidden="true">
                      {[3, 8, 13, 18, 23, 28, 33, 37].map((x, i) => (
                        <line
                          key={x}
                          x1={x}
                          x2={x}
                          y1={i % 2 === 0 ? 4 : 2}
                          y2={i % 2 === 0 ? 16 : 18}
                          stroke="#111114"
                          strokeWidth="2.4"
                          strokeLinecap="round"
                        />
                      ))}
                    </svg>
                    <span className="text-[11px] font-semibold tabular-nums text-[#111114]">
                      {fmtMMSS(a.duration ?? 0)}
                    </span>
                  </span>
                ))}
              </div>
            </div>

            {/* Countdown to the automatic return to the day's tickets. */}
            {backToListAt && (
              <button
                type="button"
                onClick={() => void backToTasks()}
                className="anywhere mt-3 text-center text-[13px] font-semibold text-charcoal/55 transition active:scale-95"
              >
                {t("backToTasks")}{" "}
                <span className="tabular-nums">
                  ({fmtMMSS(signOutIn ?? 0)})
                </span>
              </button>
            )}
            {/* The task was stopped from the admin side, not ended here. */}
            {completedSession.endedByAdmin && (
              <p
                role="status"
                dir="auto"
                className="animate-fade-in mt-[16px] max-w-[88vw] rounded-[14px] border border-[#F3C2C2] bg-[#FDEEEE] px-[16px] py-[10px] text-center text-[15px] font-semibold leading-snug text-[#B42318]"
              >
                {t("taskEndedByAdmin")}
              </p>
            )}
            <div
              className="mt-[16px] flex h-[64px] w-[min(242px,64vw)] items-center justify-center gap-[12px] rounded-full bg-[linear-gradient(180deg,#DFFCE6_0%,#D2F7DC_100%)] shadow-[0_10px_24px_rgba(0,138,37,0.20)]"
              aria-label={t("a11yTaskCompleted")}
            >
              <span className="flex h-[30px] w-[30px] items-center justify-center rounded-full bg-[#008A25]">
                <CheckCircle2 className="h-[17px] w-[17px] text-white" strokeWidth={3} />
              </span>
              <FitText max={21} min={12} nowrap className="font-bold tracking-[-0.01em] text-[#008A25]">
                {t("completed")}
              </FitText>
            </div>
          </>
        )}
      </div>

      {/* Overlays */}
      {pushSettingsOpen && (
        <NotificationSettingsSheet
          open={pushSettingsOpen}
          onClose={() => setPushSettingsOpen(false)}
          state={pushState}
          grantedOff={pushState === "disabled" && notificationPermission() === "granted"}
          platform={isIOS ? "ios" : /Android/.test(navigator.userAgent) ? "android" : "other"}
          busy={pushBusy}
          error={pushError}
          onEnable={() => void enablePush()}
          onDisable={() => void disablePush()}
        />
      )}
      {notifOpen && (
        <NotificationSheet
          open={notifOpen}
          onClose={() => setNotifOpen(false)}
          items={notifications}
          loading={notifLoading}
          onMarkAll={() => void markAllNotificationsRead()}
          onOpenItem={(n) => void openNotification(n)}
        />
      )}
      {mediaViewer && (
        <MediaViewer
          items={mediaViewer.list}
          initialIndex={mediaViewer.index}
          onClose={() => setMediaViewer(null)}
        />
      )}
      {overlay === "location" && verified && locationAction && (
        <LocationPermission
          // Face + PIN are already done here: the location fix is the last
          // step. It is requested from the member's tap (iOS Home Screen
          // apps can hang on a request made without one); when the browser
          // already reports the permission as granted it is read silently.
          onGranted={(pos) => {
            // The fix completes the step the token was issued for: Check In
            // (creates the record + session) or the ticket start (creates
            // the task with the ticket's number). A refused or failed
            // request leaves nothing behind; the member can retry the
            // dialog — the token is only consumed by the server.
            setOverlay("none");
            if (locationAction === "check_in") void completeCheckIn(pos);
            else void startSelectedTicket(pos);
          }}
          onCancel={() => {
            // Back to where the flow started — no record was written, no
            // task was created, and the token is still unused.
            setOverlay("none");
          }}
        />
      )}
      {cameraGate && (
        <CameraPermission
          onGranted={() => {
            setOverlay(cameraGate);
            setCameraGate(null);
          }}
          onNotNow={() => {
            // Nothing was verified: the pending purpose is dropped.
            setVerifyPurpose(null);
            setCameraGate(null);
          }}
        />
      )}
      {pinFlow && overlay === "pin" && (
        <PinVerificationFlow
          purpose={pinFlow.purpose}
          taskId={pinFlow.taskId}
          onComplete={(verification) => {
            if (pinFlow.purpose === "end_task") {
              setEndVerification(verification.token);
              setPinFlow(null);
              setEndLocationPrompt(true);
              setOverlay("none");
            } else {
              // Face+PIN both done: carry the combined token to the
              // location dialog, which completes the action.
              setPinToken(null);
              setPinFlow(null);
              setVerified({
                userId: verification.userId,
                name: verification.name,
                token: verification.token,
                tokenExpiresAt: verification.expiresAt,
              });
              setOverlay("location");
            }
          }}
          onCancel={() => {
            const purpose = pinFlow.purpose;
            setPinFlow(null);
            setPinToken(null);
            setOverlay("none");
            if (purpose === "end_task") setEnding(false);
            else setVerifyPurpose(null);
          }}
        />
      )}
      {overlay === "selfie" && verifyPurpose && (
        <SelfieVerification
          purpose={verifyPurpose}
          pinToken={pinToken}
          onClose={() => {
            setVerifyPurpose(null);
            setOverlay("none");
          }}
          onVerified={handleVerified}
        />
      )}
      {overlay === "attachments" && activeSession && (
        <AttachmentCapture
          attachments={[...attachments, ...audio]}
          onSaveCapture={handleSaveCapture}
          onDelete={handleDeleteAttachment}
          onClose={() => setOverlay(cameraReturnTo)}
          saving={saving}
          taskId={activeSession.taskId}
        />
      )}
      {overlay === "review" && (
        <AttachmentReview
          attachments={[...attachments, ...audio]}
          onRemove={handleDeleteAttachment}
          onClose={() => setOverlay("none")}
          onAddMore={
            activeSession
              ? () => {
                  setCameraReturnTo("review");
                  openCameraOverlay("attachments");
                }
              : undefined
          }
        />
      )}
      {overlay === "language" && <LanguageSheet onClose={() => setOverlay("none")} />}
      {showChangePin && (
        <ChangePinSheet
          onClose={() => setShowChangePin(false)}
          onDone={() => {
            setShowChangePin(false);
            setFlowError(null);
          }}
        />
      )}
      {endLocationPrompt && activeSession && (
        <LocationPermission
          onGranted={(pos) => {
            setEndLocationPrompt(false);
            // The request runs with the task screen showing: the End Task
            // pill's own counter (started at confirm) holds at 75% until
            // the server answers.
            setOverlay("none");
            void completeTask(pos);
          }}
          onCancel={() => {
            // Back to the running task — nothing was ended, no GPS saved.
            setEndLocationPrompt(false);
            setEnding(false);
          }}
        />
      )}
      {overlay === "end" && activeSession && (
        <EndDialog
          onClose={() => setOverlay("none")}
          onConfirm={handleEndTask}
          ending={ending}
        />
      )}
      {/* Also on the task screen itself, after a failed end: the End Task
          pill is back to normal there and this says why. */}
      {endError && activeSession && !ending && (
        <p className="anywhere fixed inset-x-10 bottom-24 z-[66] text-center text-[14px] font-semibold leading-snug text-end-red">
          {endError}
        </p>
      )}

      {/* Connection Lost popup — informational only; the task timer and
          all task state continue unaffected underneath it. */}
      {connection.offline && (
        <ConnectionLostPopup
          checking={connection.checking}
          retryFailed={connection.retryFailed}
          onRetry={() => void connection.retry()}
        />
      )}
    </main>
  );
}

/**
 * The End Task pill. At rest its dark-red fill shows the task's real
 * upload progress (photos + videos + audio). While the end request is in
 * flight (`ending`) the SAME fill span is driven by the end progress —
 * 1% → 75%, held until the server answers, then 100% only on the server's
 * confirmation (lib/endProgress) — and the label reads "Ending… n%".
 *
 * The fill's width is written here from that one value on every frame; no
 * CSS animation moves it. The upload fill keeps its 700ms width transition
 * (it only changes per uploaded chunk); the end fill is already eased in
 * JS, so the transition is dropped for it.
 *
 * This is a component of its own only so the per-frame subscription
 * re-renders the pill, not the whole task screen.
 */
function EndTaskButton({
  mediaPercent,
  ready,
  failed,
  ending,
  progress,
  onOpen,
}: {
  /** Upload progress 0–1 across all task media. */
  mediaPercent: number;
  ready: boolean;
  failed: boolean;
  ending: boolean;
  progress: EndProgress;
  onOpen: () => void;
}) {
  const { t, rtl } = useI18n();
  const { value } = useSyncExternalStore(
    progress.subscribe,
    progress.getSnapshot,
    progress.getSnapshot,
  );
  const shown = ending ? value : Math.round(mediaPercent * 100);
  const label = ending ? t("ending") : failed ? t("uploadFailed") : t("end");
  const percent = ending || !ready ? `${shown}%` : null;

  return (
    <button
      type="button"
      onClick={onOpen}
      data-testid="end-task-button"
      disabled={!ready || ending}
      role={ending ? "progressbar" : undefined}
      aria-label={ending ? t("ending") : ready ? t("end") : undefined}
      aria-valuemin={ending ? 1 : undefined}
      aria-valuemax={ending ? 100 : undefined}
      aria-valuenow={ending ? Math.round(value) : undefined}
      style={{
        background:
          "linear-gradient(180deg, rgba(255,59,48,0.16) 0%, rgba(255,59,48,0.10) 100%)",
      }}
      className="action-pill relative mt-[24px] h-[64px] w-[min(242px,64vw)] overflow-hidden border-[#F5C9C5] shadow-[0_8px_22px_rgba(255,59,48,0.16)] disabled:opacity-100 disabled:active:scale-100"
    >
      {/* Dark-red progress fill, growing from the left edge and clipped
          by the pill's rounded overflow container. */}
      <span
        data-testid="end-task-fill"
        className={`absolute inset-y-0 start-0 rounded-e-full bg-[linear-gradient(180deg,#E8352A_0%,#C92418_100%)] ${
          ending ? "" : "transition-[width] duration-700 ease-out"
        }`}
        style={{ width: `${shown}%` }}
        aria-hidden="true"
      />
      {/* Content: red copy underneath + white copy clipped to the fill
          width, so covered letters turn white and uncovered ones stay
          red. The label is fitted once; the percentage (tabular digits,
          so its width never varies) sits beside it. */}
      <span className="relative z-10 flex items-center justify-center">
        <span className="flex items-center">
          <span className="me-[12px] h-[18px] w-[18px] shrink-0 rounded-[5px] bg-end-red" aria-hidden="true" />
          <FitText max={19} min={12} nowrap className="font-bold tracking-[-0.01em] text-end-red">
            {label}
          </FitText>
          {percent && (
            <span className="whitespace-nowrap text-[19px] font-bold tabular-nums tracking-[-0.01em] text-end-red">
              {" "}
              {percent}
            </span>
          )}
        </span>
        {!failed && (
          <span
            aria-hidden="true"
            className={`absolute inset-0 flex items-center justify-center ${
              ending ? "" : "transition-[clip-path] duration-700 ease-out"
            }`}
            style={{ clipPath: rtl ? `inset(0 0 0 ${100 - shown}% round 9999px)` : `inset(0 ${100 - shown}% 0 0 round 9999px)` }}
          >
            <span className="flex items-center">
              <span className="me-[12px] h-[18px] w-[18px] shrink-0 rounded-[5px] bg-white" />
              <FitText max={19} min={12} nowrap className="font-bold tracking-[-0.01em] text-white">
                {label}
              </FitText>
              {percent && (
                <span className="whitespace-nowrap text-[19px] font-bold tabular-nums tracking-[-0.01em] text-white">
                  {" "}
                  {percent}
                </span>
              )}
            </span>
          </span>
        )}
      </span>
    </button>
  );
}
