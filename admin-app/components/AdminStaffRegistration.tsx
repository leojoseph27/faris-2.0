"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, Camera, Check, Loader2, UserRound, X } from "lucide-react";
import { useCamera } from "@/lib/useCamera";
import { embedFace, grabSquareFrame } from "@/lib/face";
import { API_BASE } from "@/lib/api";
import { useAdminI18n } from "@/components/AdminI18nProvider";
import { invalidate } from "@/lib/apiCache";
import { Tooltip } from "@/components/Tooltip";

type Stage = "name" | "capture" | "saving" | "done" | "error";
type PosePhase = "instruction" | "live";

/**
 * How long the pose-instruction GIF plays inside the camera container
 * before the live camera takes over for automatic capture.
 */
const INSTRUCTION_MS = 3000;
/** Interval between automatic face-detection passes (one embed call each). */
const DETECT_INTERVAL_MS = 1200;
/** Consecutive positive detections required before a pose is captured. */
const STABLE_HITS_REQUIRED = 2;

const POSE_KEYS = [
  "faceCapture.poseStraight",
  "faceCapture.poseSlightlyLeft",
  "faceCapture.poseSlightlyRight",
] as const;
const POSE_SLUGS = ["straight", "left", "right"] as const;

/**
 * Admin-only staff registration (Admin panel → Settings).
 *
 * Same face-enrolment flow as the removed staff self-registration —
 * three guided poses (straight / slightly-left / slightly-right), each
 * embedded by the SAME face service via /backend/api/face/embed — but
 * the profile is saved through the admin-guarded endpoint
 * POST /backend/api/admin/staff/register, so only an authenticated
 * Admin can create staff records.
 *
 * With `member` set, the SAME flow registers (or re-registers) the face
 * of an existing staff member: the name step is skipped and the request
 * carries that member's id, so the captures are stored on their record.
 *
 * Hands-free capture: each pose starts with its instruction GIF inside
 * the camera container, then switches to the live camera and captures
 * automatically once the face service detects a face held stable for two
 * consecutive passes. No capture button. The save still goes through the
 * existing registration API — nothing is marked registered until it
 * completes successfully.
 */
/** Camera failure kind (lib/useCamera) → dictionary key. */
const CAMERA_ERROR_KEY: Record<string, string> = {
  denied: "faceCapture.cameraDenied",
  notfound: "faceCapture.noCameraDetected",
  inuse: "faceCapture.cameraInUse",
  insecure: "faceCapture.cameraInsecure",
  unsupported: "faceCapture.cameraUnsupported",
  timeout: "faceCapture.cameraTimeout",
  unknown: "faceCapture.cameraFailedStart",
};

export default function AdminStaffRegistration({
  onClose,
  onRegistered,
  member = null,
  departmentId = null,
}: {
  onClose: () => void;
  /** Called after successful registration with the staff member. */
  onRegistered?: (userId: number, name: string) => void;
  /** Existing staff member to register the face for; omit to create a new one. */
  member?: { id: number; name: string } | null;
  /**
   * Department for a NEW staff member. Only the Superadmin sends it: a
   * Department Admin's members always join the Admin's own department, which
   * the backend decides regardless of what the request says.
   */
  departmentId?: number | null;
}) {
  const [name, setName] = useState(member?.name ?? "");
  const [stage, setStage] = useState<Stage>(member ? "capture" : "name");
  const [shots, setShots] = useState<(string | null)[]>([null, null, null]);
  const [embeddings, setEmbeddings] = useState<(number[] | null)[]>([null, null, null]);
  const [step, setStep] = useState(0);
  const [posePhase, setPosePhase] = useState<PosePhase>("instruction");
  const { t } = useAdminI18n();
  const [liveStatusKey, setLiveStatusKey] = useState<string>("lookAtCamera");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Duplicate-name pre-check in flight (name step Continue button). */
  const [checkingName, setCheckingName] = useState(false);
  /** Mandatory 4-digit PIN for NEW members (leading zeroes kept). */
  const [pin, setPin] = useState("");
  const [pinConfirm, setPinConfirm] = useState("");
  // The camera is only needed at the capture stage: defer the start until
    // then so the name stage (and an early close) can never leave a
    // pending camera request behind.
    const { videoRef, status, error: cameraError, retry } = useCamera("user", stage === "capture");
  const ready = status === "ready";
  const failed = status === "error";
  const backdropRef = useRef<HTMLDivElement>(null);

  // Refs mirror state so the automatic detection loop always reads fresh
  // values without re-arming its interval on every render.
  const stepRef = useRef(step);
  stepRef.current = step;
  const posePhaseRef = useRef(posePhase);
  posePhaseRef.current = posePhase;
  const readyRef = useRef(ready);
  readyRef.current = ready;
  const detectingRef = useRef(false); // one embed request at a time
  const stableHitsRef = useRef(0);
  // Set below (after `register`); lets the auto loop submit captures.
  const registerRef = useRef<(e: (number[] | null)[], s: (string | null)[]) => Promise<void>>(
    async () => {},
  );

  const captured = shots.filter(Boolean).length;

  // Refs mirror the captured arrays so the auto flow can submit the very
  // frames it just stored without waiting for a render.
  const shotsRef = useRef(shots);
  shotsRef.current = shots;
  const embeddingsRef = useRef(embeddings);
  embeddingsRef.current = embeddings;

  /** New pose → play its instruction GIF first. */
  useEffect(() => {
    if (stage !== "capture") return;
    setPosePhase("instruction");
    stableHitsRef.current = 0;
    const t = window.setTimeout(() => setPosePhase("live"), INSTRUCTION_MS);
    return () => window.clearTimeout(t);
  }, [step, stage]);

  /**
   * Automatic capture loop (live phase only): every DETECT_INTERVAL_MS
   * grab a frame and run the SAME face-service embedding used by manual
   * capture. A pose is captured only after the face is detected on two
   * consecutive passes (stable); any miss resets the counter. One embed
   * request runs at a time; a captured pose never re-captures.
   */
  useEffect(() => {
    if (stage !== "capture" || posePhase !== "live") return;
    let cancelled = false;

    const tick = async () => {
      if (cancelled || detectingRef.current) return;
      const video = videoRef.current;
      if (!video || !readyRef.current) return;
      const canvas = grabSquareFrame(video);
      if (!canvas) return;
      detectingRef.current = true;
      try {
        const embedding = await embedFace(canvas);
        if (cancelled) return;
        if (!embedding) {
          // Face lost or outside the guide — restart the stability count.
          stableHitsRef.current = 0;
          setLiveStatusKey("centreFaceOval");
          return;
        }
        stableHitsRef.current += 1;
        if (stableHitsRef.current < STABLE_HITS_REQUIRED) {
          setLiveStatusKey("holdStill");
          return;
        }
        // Stable — capture this pose once, then advance to the next GIF.
        const i = stepRef.current;
        const url = canvas.toDataURL("image/jpeg", 0.9);
        setShots((prev) => {
          const next = [...prev];
          next[i] = url;
          return next;
        });
        setEmbeddings((prev) => {
          const next = [...prev];
          next[i] = embedding;
          return next;
        });
        stableHitsRef.current = 0;
        if (i < 2) {
          setStep(i + 1); // pose change effect plays the next GIF
        } else {
          setLiveStatusKey("allCapturesDone");
          // All three poses captured — submit via the existing API.
          void registerRef.current(embeddingsRef.current, shotsRef.current);
        }
      } finally {
        detectingRef.current = false;
      }
    };

    const id = window.setInterval(() => void tick(), DETECT_INTERVAL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [stage, posePhase, videoRef]);

  /**
   * Submits the three captures through the existing admin-guarded
   * registration API. Called automatically after the third capture;
   * also reused verbatim as the manual retry when a save fails.
   */
  const register = useCallback(
    async (finalEmbeddings: (number[] | null)[], finalShots: (string | null)[]) => {
      if (!name.trim()) {
        setError(t("faceCapture.nameRequired"));
        return;
      }
      if (finalEmbeddings.some((e) => !e) || finalShots.some((s) => !s)) {
        setStage("capture");
        setError(t("faceCapture.threeCapturesRequired"));
        return;
      }
      setStage("saving");
      setError(null);
      try {
        invalidate(""); // the staff list changes
        const res = await fetch(`${API_BASE}/api/admin/staff/register`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: name.trim(),
            ...(member ? { userId: member.id } : {}),
            ...(!member && departmentId != null ? { departmentId } : {}),
            embeddings: finalEmbeddings as number[][],
            photos: finalShots as string[],
            ...(!member ? { pin } : {}),
          }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          userId?: number;
          error?: string;
        };
        if (!res.ok || !data.ok) {
          // Duplicate name: reopen the NAME step so the Admin can correct
          // it — no face was registered, nothing was created.
          if (res.status === 409) {
            setStage("name");
            setError(data.error ?? t("faceCapture.staffAlreadyExists"));
            return;
          }
          setStage("capture");
          setError(
            data.error ??
              (res.status === 401 || res.status === 403
                ? t("faceCapture.onlyAuthenticatedAdmin")
                : t("faceCapture.registrationFailedServer")),
          );
          return;
        }
        setStage("done");
        if (data.userId) onRegistered?.(data.userId, name.trim());
        window.setTimeout(onClose, 2200);
      } catch {
        setStage("capture");
        setError(t("faceCapture.couldNotReachServerConnection"));
      }
    },
    [name, member, departmentId, pin, onClose, onRegistered],
  );
  // The auto-capture loop (declared above) always submits via the latest
  // `register`, so the name/member changes are never read stale.
  registerRef.current = register;

  /** Clears a captured slot so the automatic loop re-captures that pose. */
  function retake(index: number) {
    if (stage !== "capture") return;
    setShots((prev) => {
      const next = [...prev];
      next[index] = null;
      return next;
    });
    setEmbeddings((prev) => {
      const next = [...prev];
      next[index] = null;
      return next;
    });
    setStep(index);
  }

  return (
    <div
      ref={backdropRef}
      className="anim-fade fixed inset-0 z-[70] flex items-center justify-center overflow-y-auto bg-[#14182E]/35 p-[14px] backdrop-blur-[6px] sm:p-[24px]"
      onMouseDown={(e) => {
        if (e.target === backdropRef.current && stage !== "saving") onClose();
      }}
    >
      <div className="glass-pop anim-dialog bg-white/95 relative max-h-[92dvh] w-full max-w-[520px] overflow-y-auto rounded-[22px] p-[18px] md:p-[24px]">
        {/* Header */}
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-[12px]">
            {stage === "capture" && !member && (
              <Tooltip label={t("faceCapture.backToDetails")}>
                <button
                  type="button"
                  aria-label={t("faceCapture.backToDetails")}
                  onClick={() => setStage("name")}
                  className="flex h-[34px] w-[34px] items-center justify-center rounded-full bg-[#14182E]/[0.05] text-charcoal transition hover:bg-[#14182E]/[0.09]"
                >
                  <ArrowLeft className="rtl-flip h-[20px] w-[20px]" strokeWidth={2.2} />
                </button>
              </Tooltip>
            )}
            <h2 className="text-[19px] font-bold tracking-[-0.015em] text-charcoal">
              {member ? t("staff.registerFace") : t("staff.registerStaff")}
            </h2>
          </div>
          <Tooltip label={t("common.close")}>
            <button
              type="button"
              aria-label={t("common.close")}
              onClick={onClose}
              disabled={stage === "saving"}
              className="flex h-[34px] w-[34px] items-center justify-center rounded-full bg-[#14182E]/[0.05] text-charcoal/60 transition hover:bg-[#14182E]/[0.09] hover:text-charcoal disabled:opacity-40"
            >
              <X className="h-[20px] w-[20px]" strokeWidth={2.2} />
            </button>
          </Tooltip>
        </div>

        {/* Existing member: who the face is being registered for */}
        {member && stage === "capture" && (
          <div className="mt-[16px] flex items-center gap-[16px] rounded-[16px] bg-[var(--g-surface-inset)] p-[16px]">
            <UserRound className="h-[30px] w-[30px] shrink-0 text-charcoal" strokeWidth={1.8} />
            <div className="min-w-0 flex-1">
              <p className="text-[16px] font-bold text-charcoal">{member.name}</p>
              <p className="mt-[2px] text-[13px] leading-snug text-charcoal/55">
                {t("faceCapture.existingMemberCaptureNote")}
              </p>
            </div>
          </div>
        )}

        {/* Step 1 — staff details */}
        {stage === "name" && (
          <>
            <div className="mt-[20px] flex items-center gap-[16px] rounded-[16px] bg-[var(--g-surface-inset)] p-[16px]">
              <UserRound className="h-[30px] w-[30px] shrink-0 text-charcoal" strokeWidth={1.8} />
              <div className="min-w-0 flex-1">
                <label htmlFor="admin-staff-name" className="text-[16px] font-bold text-charcoal">
                  {t("faceCapture.staffNameLabel")} <span className="text-[#B42318]">*</span>
                </label>
                <input
                  id="admin-staff-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={t("faceCapture.namePlaceholder")}
                  className="field mt-[6px]"
                />
                <p className="mt-[8px] text-[13px] leading-snug text-charcoal/55">
                  {t("faceCapture.afterSavingNameNote")}
                  {!member && (
                    <>
                      <label className="mt-[12px] block">
                        <span className="text-[13px] font-bold text-charcoal/60">
                          {t("faceCapture.pinLabel")} <span className="text-[#B42318]">*</span>
                        </span>
                        <input
                          type="password"
                          inputMode="numeric"
                          autoComplete="new-password"
                          maxLength={4}
                          value={pin}
                          onChange={(e) => setPin(e.target.value.replace(/[^0-9]/g, "").slice(0, 4))}
                          placeholder="&bull;&bull;&bull;&bull;"
                          className="mt-[6px] w-full rounded-[14px] border border-[#D5DBEA] bg-white px-[14px] py-[10px] text-center text-[20px] font-bold tracking-[0.4em] text-charcoal outline-none focus:border-[#5B3FD1]"
                        />
                      </label>
                      <label className="mt-[10px] block">
                        <span className="text-[13px] font-bold text-charcoal/60">{t("faceCapture.pinConfirmLabel")}</span>
                        <input
                          type="password"
                          inputMode="numeric"
                          autoComplete="new-password"
                          maxLength={4}
                          value={pinConfirm}
                          onChange={(e) => setPinConfirm(e.target.value.replace(/[^0-9]/g, "").slice(0, 4))}
                          placeholder="&bull;&bull;&bull;&bull;"
                          className="mt-[6px] w-full rounded-[14px] border border-[#D5DBEA] bg-white px-[14px] py-[10px] text-center text-[20px] font-bold tracking-[0.4em] text-charcoal outline-none focus:border-[#5B3FD1]"
                        />
                      </label>
                    </>
                  )}
                </p>
              </div>
            </div>
            {error && (
              <p className="mt-[12px] text-[14px] font-semibold text-[#B42318]">{error}</p>
            )}
            <button
              type="button"
              disabled={checkingName}
              onClick={async () => {
                if (!name.trim()) {
                  setError(t("faceCapture.nameRequired"));
                  return;
                }
                if (!/^\d{4}$/.test(pin)) {
                  setError(t("faceCapture.pinRequired"));
                  return;
                }
                if (pin !== pinConfirm) {
                  setError(t("faceCapture.pinMismatch"));
                  return;
                }
                // Pre-check the name BEFORE any face capture: a duplicate
                // never reaches the camera, and the form stays open with
                // the name editable.
                setCheckingName(true);
                setError(null);
                try {
                  const res = await fetch(
                    `${API_BASE}/api/admin/staff/check-name?name=${encodeURIComponent(name.trim())}`,
                  );
                  const data = (await res.json().catch(() => ({}))) as {
                    ok?: boolean;
                    exists?: boolean;
                    error?: string;
                  };
                  if (res.ok && data.exists) {
                    setError(t("faceCapture.staffAlreadyExists"));
                    return;
                  }
                  if (!res.ok) {
                    setError(data.error ?? t("faceCapture.couldNotCheckName"));
                    return;
                  }
                  setStage("capture");
                } catch {
                  setError(t("faceCapture.couldNotReachServerConnection"));
                } finally {
                  setCheckingName(false);
                }
              }}
              className="btn btn-lg btn-primary mt-[20px] w-full"
            >
              <Camera className="h-[20px] w-[20px]" strokeWidth={2.2} />
              {checkingName ? t("common.checkingName") : t("faceCapture.continueToFaceCapture")}
            </button>
          </>
        )}

        {/* Step 2 — three guided face captures (fully automatic) */}
        {stage === "capture" && (
          <>
            <div className="mt-[16px] grid grid-cols-3 gap-[10px]">
              {[0, 1, 2].map((i) => (
                <div
                  key={i}
                  className={`rounded-[16px] px-1 pb-[8px] pt-[10px] text-center transition ${
                    step === i && shots[i] === null
                      ? "bg-[#EFEAFB] ring-2 ring-accent/50"
                      : "bg-[var(--g-surface-inset)]"
                  }`}
                >
                  <span
                    className={`mx-auto block h-[64px] w-[64px] overflow-hidden rounded-full bg-[#EDF1FB] ${
                      shots[i] ? "grayscale-[0.4]" : ""
                    }`}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={`/face-guide/step${i + 1}-${POSE_SLUGS[i]}.gif`}
                      alt={t("faceCapture.poseN", { n: i + 1 })}
                      className="h-full w-full object-cover"
                      draggable={false}
                    />
                  </span>
                  <p className="mt-[4px] text-[13px] font-semibold leading-tight text-charcoal">
                    {t(POSE_KEYS[i])}
                  </p>
                </div>
              ))}
            </div>

            <div className="relative mt-[16px] aspect-[4/3] w-full overflow-hidden rounded-[16px] bg-[#B9BCC2]">
              <video
                ref={videoRef}
                playsInline
                muted
                autoPlay
                className={`h-full w-full scale-x-[-1] object-cover transition-opacity duration-500 ${
                  ready && posePhase === "live" ? "opacity-100" : "opacity-0"
                }`}
              />

              {/* Instruction GIF — plays INSIDE the camera container, same
                  size as the live preview, then hands over to the camera. */}
              {posePhase === "instruction" && (
                <div className="absolute inset-0 flex flex-col items-center justify-end bg-[#0B1020] pb-[14px]">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={`/face-guide/step${step + 1}-${POSE_SLUGS[step]}.gif`}
                    alt={t("faceCapture.instructionAria", { pose: t(POSE_KEYS[step]) })}
                    className="h-full w-full object-cover"
                    draggable={false}
                  />
                  <div className="absolute inset-x-0 bottom-0 flex items-center justify-center gap-[8px] bg-black/45 py-[10px]">
                    <Loader2 className="h-[16px] w-[16px] animate-spin text-white/85" />
                    <p className="text-[14px] font-semibold text-white">
                      {t("faceCapture.watchThenCamera", { pose: t(POSE_KEYS[step]) })}
                    </p>
                  </div>
                </div>
              )}

              {!ready && posePhase === "live" && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-[10px] text-[15px] text-white/85">
                  <p>
                    {failed
                      ? cameraError
                        ? t(CAMERA_ERROR_KEY[cameraError.kind] ?? "faceCapture.cameraUnavailable")
                        : t("faceCapture.cameraUnavailable")
                      : t("faceCapture.startingCamera")}
                  </p>
                  {failed && (
                    <button
                      type="button"
                      onClick={retry}
                      className="btn btn-sm btn-primary"
                    >
                      {t("common.tryAgain")}
                    </button>
                  )}
                </div>
              )}

              {/* Vertical oval face guide (live phase only) */}
              {posePhase === "live" && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute left-1/2 top-[3%] bottom-[30%] w-[47%] -translate-x-1/2 rounded-[50%] border-[3px] border-white/90 shadow-[0_0_0_100vmax_rgba(0,0,0,0.18)]"
                />
              )}

              {/* Live status — no capture button; capture is automatic. */}
              {posePhase === "live" && ready && (
                <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-center bg-black/45 py-[10px]">
                  {liveStatusKey === "holdStill" ? (
                    <span className="flex items-center gap-[8px] text-[14px] font-semibold text-white">
                      <Loader2 className="h-[16px] w-[16px] animate-spin" />
                      {t(`faceCapture.${liveStatusKey}`)}
                    </span>
                  ) : (
                    <p className="text-[14px] font-semibold text-white">{t(`faceCapture.${liveStatusKey}`)}</p>
                  )}
                </div>
              )}
            </div>

            {/* Captured images */}
            <p className="mt-[14px] text-[15px] font-bold text-charcoal">
              {t("faceCapture.capturedImages", { count: captured })}
            </p>
            <div className="mt-[8px] grid grid-cols-3 gap-[10px]">
              {shots.map((shot, i) =>
                shot ? (
                  <Tooltip label={t("faceCapture.retakeCapture", { n: i + 1 })}>
                    <button
                      key={i}
                      type="button"
                      aria-label={t("faceCapture.retakeCapture", { n: i + 1 })}
                      onClick={() => retake(i)}
                      disabled={stage !== "capture"}
                      className="relative aspect-[3/2] overflow-hidden rounded-[12px] border border-[var(--g-line)] transition active:scale-95"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={shot} alt={t("faceCapture.faceN", { n: i + 1 })} className="h-full w-full object-cover" />
                      <span className="absolute end-[5px] top-[5px] flex h-[20px] w-[20px] items-center justify-center rounded-full bg-[#0E9F6E]">
                        <Check className="h-[13px] w-[13px] text-white" strokeWidth={3.2} />
                      </span>
                    </button>
                  </Tooltip>
                ) : (
                  <div
                    key={i}
                    aria-hidden="true"
                    className="flex aspect-[3/2] items-center justify-center rounded-[12px] border border-[var(--g-line)] bg-[#F3F4F9]"
                  >
                    <span className="text-[22px] text-charcoal/30">＋</span>
                  </div>
                ),
              )}
            </div>

            {error && (
              <>
                <p className="mt-[12px] text-[14px] font-semibold text-[#B42318]">{error}</p>
                {/* Manual retry only appears when a save failed — the
                    automatic flow itself needs no buttons. */}
                <button
                  type="button"
                  onClick={() => void register(embeddings, shots)}
                  disabled={captured < 3}
                  className="btn btn-lg btn-primary mt-[12px] w-full"
                >
                  <Check className="h-[20px] w-[20px]" strokeWidth={2.4} />
                  {t("common.trySavingAgain")}
                </button>
              </>
            )}
            {!error && captured === 3 && (
              <button
                type="button"
                onClick={() => void register(embeddings, shots)}
                className="btn btn-lg btn-secondary mt-[12px] w-full"
              >
                <Check className="h-[20px] w-[20px]" strokeWidth={2.4} />
                {member ? t("common.saveFace") : t("common.saveStaffMember")}
              </button>
            )}
          </>
        )}

        {/* Saving / done */}
        {stage === "saving" && (
          <div className="flex flex-col items-center gap-[12px] py-[48px]">
            <Loader2 className="h-[36px] w-[36px] animate-spin text-accent" />
            <p className="text-[15px] font-semibold text-charcoal/70">
              {t("faceCapture.savingProfile")}
            </p>
          </div>
        )}
        {stage === "done" && (
          <div className="flex flex-col items-center gap-[12px] py-[48px]">
            <span className="flex h-[64px] w-[64px] items-center justify-center rounded-full bg-[#E9F9EE]">
              <Check className="h-[32px] w-[32px] text-[#1A8F36]" strokeWidth={2.6} />
            </span>
            <p className="text-[20px] font-bold text-charcoal">
              {t("faceCapture.thankYouRegistering")}
            </p>
            <p className="text-[14px] text-charcoal/60">
              {t("faceCapture.canNowStartTasks", { name: name.trim() })}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
