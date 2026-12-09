"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Camera hook with iOS-Safari-safe lifecycle handling.
 *
 * - Requires a secure context (getUserMedia is blocked over plain HTTP on
 *   non-localhost origins — the most common cause of "Camera unavailable"
 *   when testing from a phone over the LAN).
 * - Maps every failure to a specific, user-friendly kind:
 *   denied / notfound / inuse / insecure / unsupported / timeout / unknown
 * - Waits for `loadedmetadata` before reporting ready, verifies the stream
 *   has a live video track, and releases tracks on unmount/retry.
 * - Never opens a second stream while one is starting (guards against
 *   duplicate streams on double-taps and React StrictMode double-runs).
 */

export type CameraStatus = "idle" | "starting" | "ready" | "error";

export type CameraErrorKind =
  | "denied"
  | "notfound"
  | "inuse"
  | "insecure"
  | "unsupported"
  | "timeout"
  | "unknown";

export interface CameraError {
  kind: CameraErrorKind;
  message: string;
}

const ERROR_MESSAGES: Record<CameraErrorKind, string> = {
  denied:
    "Camera access was denied. Allow camera access in Settings → Safari → Camera, then try again.",
  notfound: "No camera was detected on this device.",
  inuse: "The camera is already in use. Close other apps and try again.",
  insecure:
    "Camera blocked on an insecure connection. Open the app over HTTPS and try again.",
  unsupported: "This browser does not support camera access.",
  timeout: "The camera did not start in time. Tap this message to try again.",
  unknown: "The camera failed to start. Tap this message to try again.",
};

export function cameraErrorMessage(kind: CameraErrorKind): string {
  return ERROR_MESSAGES[kind];
}

export function useCamera(
  facingMode: "user" | "environment" = "user",
  enabled = true,
) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const attemptRef = useRef(0);
  /** One automatic retry for transient NotFoundError (device re-enum). */
  const notFoundRetriesRef = useRef(0);
  const startRef = useRef<() => void>(() => {});
  const [status, setStatus] = useState<CameraStatus>("idle");
  const [error, setError] = useState<CameraError | null>(null);

  const stopStream = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  }, []);

  const stop = useCallback(() => {
    // Invalidate any in-flight getUserMedia attempt: when the browser
    // finally resolves it (it can take arbitrarily long while a permission
    // prompt sits unanswered), the superseded check below stops its tracks
    // immediately — otherwise the stream would come back LATER and hold
    // the camera device forever, wedging every future camera start
    // (observed on production: repeated overlay open/close left a pending
    // request behind, and the next camera never turned on).
    attemptRef.current += 1;
    stopStream();
    setStatus("idle");
    setError(null);
  }, []);

  const start = useCallback(async () => {
    stopStream();
    setError(null);

    if (typeof window === "undefined") return;

    // getUserMedia is only exposed on secure origins (HTTPS or localhost).
    if (!window.isSecureContext) {
      setStatus("error");
      setError({ kind: "insecure", message: ERROR_MESSAGES.insecure });
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setStatus("error");
      setError({ kind: "unsupported", message: ERROR_MESSAGES.unsupported });
      return;
    }

    setStatus("starting");
    attemptRef.current += 1;
    const attempt = attemptRef.current;

    const timer = window.setTimeout(() => {
      setStatus("error");
      setError({ kind: "timeout", message: ERROR_MESSAGES.timeout });
    }, 8000);

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: facingMode },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });
      window.clearTimeout(timer);

      if (attempt !== attemptRef.current) {
        // A newer attempt superseded this one.
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      const track = stream.getVideoTracks()[0];
      if (!track || track.readyState !== "live") {
        throw Object.assign(new Error("No live video track"), {
          name: "NotFoundError",
        });
      }
      streamRef.current = stream;

      // Attach and wait for metadata before declaring the preview live.
      const video = videoRef.current;
      if (video) {
        video.srcObject = stream;
        await new Promise<void>((resolve) => {
          if (video.readyState >= 1) return resolve();
          video.onloadedmetadata = () => resolve();
        });
        // Safari autoplay: muted + playsInline attributes are set on the
        // element; an explicit play() is still required on iOS.
        try {
          await video.play();
        } catch {
          /* play() rejection is non-fatal — the element still renders. */
        }
      }

      if (attempt === attemptRef.current) {
        notFoundRetriesRef.current = 0; // recovered — allow future retries
        setStatus("ready");
      }
    } catch (e) {
      window.clearTimeout(timer);
      if (attempt !== attemptRef.current) return;
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;

      const name = (e as DOMException)?.name ?? "";
      let kind: CameraErrorKind = "unknown";
      if (name === "NotAllowedError") kind = "denied";
      else if (name === "NotFoundError" || name === "OverconstrainedError")
        kind = "notfound";
      else if (name === "NotReadableError") kind = "inuse";
      else if (name === "AbortError") kind = "timeout";

      // NotFoundError is frequently TRANSIENT: right after another screen
      // releases the camera, device re-enumeration may briefly report no
      // device (observed on desktop Chromium and some Android WebViews).
      // One silent delayed retry recovers it; after that surface the
      // error so the user can tap to retry.
      if (kind === "notfound" && notFoundRetriesRef.current < 1) {
        notFoundRetriesRef.current += 1;
        window.setTimeout(() => {
          if (attempt !== attemptRef.current) return;
          startRef.current();
        }, 1200);
        return;
      }

      setStatus("error");
      setError({ kind, message: ERROR_MESSAGES[kind] });
    }
  }, [facingMode, stop]);

  /** Retry entry point — also used by tappable error messages. */
  const retry = useCallback(() => {
    notFoundRetriesRef.current = 0; // manual retry always gets one more auto-retry
    void start();
  }, [start]);

  startRef.current = retry;

  useEffect(() => {
    if (!enabled) {
      stop();
      return;
    }
    void start();
    return () => {
      // Unmount: invalidate the in-flight attempt too. A getUserMedia that
      // resolves after unmount would otherwise leave its tracks live
      // forever and hold the camera device for the whole browser session.
      stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, facingMode]);

  return { videoRef, status, error, retry, stop: stopStream };
}
