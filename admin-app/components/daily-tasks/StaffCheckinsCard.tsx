"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { UserCheck } from "lucide-react";
import { Card, DataTable, Initials, Notice, Spinner, type Column } from "@/components/super/SuperUI";
import { CHECKIN_KEY, fetchAddress, kuwaitClock, type CheckinStatus, type StaffCheckin } from "@/lib/tickets";
import { useAdminI18n } from "@/components/AdminI18nProvider";

type BadgeTone = "neutral" | "success" | "error" | "info" | "warning";
const TONE: Record<CheckinStatus, BadgeTone> = {
  checked_in: "success",
  signed_out: "neutral",
  not_checked_in: "warning",
};

type Address = { pending: boolean; text: string | null };

/** Why a session that was not signed out by the member itself ended. */
const REASON_KEY: Record<string, string> = {
  account_switch: "checkins.reasonAnotherAccount",
  reauthenticated: "checkins.reasonCheckedInAgain",
  session_expired: "checkins.reasonSessionExpired",
  account_removed: "checkins.reasonAccountRemoved",
  department_archived: "checkins.reasonDepartmentDeleted",
};

/**
 * Staff check-ins of one day: every active staff member of the scope with
 * Checked in / Not checked in / Signed out, the times, where the check-in
 * happened, and what the member was assigned that day.
 *
 * Addresses are not looked up in bulk: they are resolved one at a time,
 * top to bottom, through the staff app's cached geocoder — never more than
 * one request a second, which is the geocoder's own rule. Until an address
 * arrives the coordinates stand in its place.
 */
export default function StaffCheckinsCard({
  date,
  dayText,
  staff,
  state,
  error,
  onRetry,
  showDepartment,
}: {
  date: string;
  dayText: string;
  staff: StaffCheckin[];
  state: "loading" | "ready" | "error";
  error: string | null;
  onRetry: () => void;
  /** More than one department in the list: show each member's. */
  showDepartment: boolean;
}) {
  const { t } = useAdminI18n();
  const [addresses, setAddresses] = useState<Record<number, Address>>({});

  useEffect(() => {
    setAddresses({});
    const queue = staff.filter((s) => s.checkin?.location != null);
    let stopped = false;
    void (async () => {
      for (const member of queue) {
        if (stopped) return;
        const location = member.checkin!.location!;
        setAddresses((all) => ({ ...all, [member.userId]: { pending: true, text: null } }));
        let text: string | null = null;
        try {
          text = (await fetchAddress(location.lat, location.lng)).address;
        } catch {
          text = null; // the coordinates stay on screen
        }
        if (stopped) return;
        setAddresses((all) => ({ ...all, [member.userId]: { pending: false, text } }));
        await new Promise((resolve) => setTimeout(resolve, 1100));
      }
    })();
    return () => {
      stopped = true;
    };
  }, [staff]);

  const checkedIn = staff.filter((s) => s.status === "checked_in").length;

  const columns: Column<StaffCheckin>[] = [
    {
      key: "name",
      header: t("common.staffMember"),
      width: "1.5fr",
      render: (s) => (
        <span className="flex items-center gap-[12px]">
          <Initials name={s.name} />
          <span className="min-w-0">
            <span className="block truncate font-bold text-charcoal">{s.name}</span>
            {showDepartment && s.departmentName && (
              <span className="block truncate text-[13px] text-charcoal/55">{s.departmentName}</span>
            )}
          </span>
        </span>
      ),
    },
    {
      key: "status",
      header: t("common.status"),
      width: "150px",
      render: (s) => (
        <span
          data-testid={`checkin-status-${s.userId}`}
          data-status={s.status}
          className={`inline-flex items-center gap-[6px] rounded-full px-[11px] py-[4px] text-[13px] font-semibold ${
            s.status === "checked_in"
              ? "bg-[#DDF5E5] text-[#15803D]"
              : s.status === "signed_out"
                ? "bg-[#EEF0F6] text-charcoal/70"
                : "bg-[#FDEBC8] text-[#B45309]"
          }`}
        >
          {t(CHECKIN_KEY[s.status])}
        </span>
      ),
    },
    {
      key: "evidence",
      header: t("checkins.evidenceHeader"),
      width: "110px",
      render: (s) => <EvidenceThumb checkin={s.checkin} name={s.name} />,
    },
    {
      key: "in",
      header: t("statuses.checkedIn"),
      width: "150px",
      render: (s) => (s.checkin ? kuwaitClock(s.checkin.checkedInAt) : "—"),
    },
    {
      key: "out",
      header: t("statuses.signedOut"),
      width: "170px",
      render: (s) =>
        s.checkin?.signedOutAt ? (
          <>
            {kuwaitClock(s.checkin.signedOutAt)}
            {REASON_KEY[s.checkin.signoutReason ?? ""] && (
              <span className="block text-[12px] text-charcoal/50">{t(REASON_KEY[s.checkin.signoutReason ?? ""])}</span>
            )}
          </>
        ) : (
          "—"
        ),
    },
    {
      key: "location",
      header: t("checkins.location"),
      width: "1.6fr",
      render: (s) => {
        const location = s.checkin?.location;
        if (!location) return <span className="text-charcoal/45">—</span>;
        const address = addresses[s.userId];
        const coordinates = `${location.lat.toFixed(4)}, ${location.lng.toFixed(4)}`;
        return (
          <span
            data-testid={`checkin-location-${s.userId}`}
            data-resolved={address?.text ? "true" : "false"}
            title={address?.text ?? coordinates}
            className="block"
          >
            {address?.text ? (
              <>
                {/* Two lines at most; the whole address is the tooltip. */}
                <span className="line-clamp-2 break-words text-charcoal">{address.text}</span>
                <span className="block text-[12px] text-charcoal/45">{coordinates}</span>
              </>
            ) : (
              <span className={address?.pending ? "text-charcoal/45" : "text-charcoal/70"}>
                {coordinates}
                {address?.pending ? t("checkins.lookingUpAddress") : ""}
              </span>
            )}
          </span>
        );
      },
    },
    {
      key: "tasks",
      header: t("checkins.assignedTasks"),
      width: "1.4fr",
      render: (s) => {
        const { total, completed, inProgress, seqs } = s.tasks;
        if (total === 0) return <span className="text-charcoal/45">{t("checkins.noTasksAssigned")}</span>;
        return (
          <span className="flex flex-wrap items-center gap-[6px]" data-testid={`checkin-tasks-${s.userId}`}>
            <span className="font-bold text-charcoal">
              {t("tasks.completedOfTotal", { completed, total })}
            </span>
            {inProgress > 0 && <span className="text-[13px] font-semibold text-accent">{t("checkins.oneRunning")}</span>}
            {seqs.map((seq) => (
              <span
                key={seq}
                title={t("tasks.taskNumberLabel", { seq })}
                className="rounded-full bg-[#EEF0F6] px-[8px] py-[2px] text-[12px] font-bold text-charcoal/70"
              >
                #{seq}
              </span>
            ))}
          </span>
        );
      },
    },
  ];

  return (
    <Card
      icon={<UserCheck className="h-[24px] w-[24px]" strokeWidth={2.1} />}
      title={t("checkins.staffCheckinsTitle")}
      subtitle={t("checkins.checkedInCount", { day: dayText, checked: checkedIn, total: staff.length })}
      className="mt-[18px]"
    >
      {state === "loading" ? (
        <Spinner label={t("common.loadingCheckins")} />
      ) : state === "error" ? (
        <div className="flex flex-col items-center gap-[12px] py-8" data-testid="checkins-error">
          <Notice tone="error">{error ?? t("checkins.couldNotLoadCheckins")}</Notice>
          <button
            type="button"
            onClick={onRetry}
            className="btn btn-md btn-secondary"
          >
            {t("common.retry")}
          </button>
        </div>
      ) : (
        <div data-testid="checkins-card">
          <DataTable columns={columns} rows={staff} rowKey={(s) => s.userId} empty={t("staff.noStaffInScope")} />
        </div>
      )}
    </Card>
  );
}


/* ------------------------------------------------------------------ */
/* Face-verification evidence thumbnail + enlarge dialog               */
/* ------------------------------------------------------------------ */

/** Fullscreen ID-capture preview: portal to document.body, viewport-centred,
 *  Escape / backdrop / close-button dismissal, page scroll locked while open
 *  (previous scroll position preserved on close). */
function EvidenceThumb({
  checkin,
  name,
}: {
  checkin: StaffCheckin["checkin"];
  name: string;
}) {
  const { t } = useAdminI18n();
  const [open, setOpen] = useState(false);
  const [broken, setBroken] = useState(false);
  const ref = checkin?.verificationId ? `v${checkin.verificationId}` : null;

  // Escape closes; the page cannot scroll while the preview is open.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    const prevOverflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.documentElement.style.overflow = prevOverflow;
    };
  }, [open]);

  if (!ref || broken) {
    return (
      <span
        title={t("checkins.evidenceMissing")}
        className="inline-flex h-[48px] items-center rounded-full bg-[#EEF0F6] px-[12px] text-[12px] font-semibold text-charcoal/45"
      >
        {t("checkins.evidenceMissing")}
      </span>
    );
  }

  const caption = `${name}${checkin?.checkedInAt ? ` · ${kuwaitClock(checkin.checkedInAt)}` : ""}`;

  return (
    <>
      <button
        type="button"
        aria-label={t("checkins.evidenceEnlarge")}
        title={t("checkins.evidenceEnlarge")}
        onClick={() => setOpen(true)}
        className="id-capture-thumbnail ring-1 ring-[#D5DBEA] transition hover:ring-2 hover:ring-[#5B3FD1]"
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={`/api/media-source?ref=${ref}`}
          alt={t("checkins.evidenceAlt")}
          className="id-capture-thumbnail-img"
          onError={() => setBroken(true)}
        />
      </button>

      {open &&
        createPortal(
          <div
            className="id-capture-preview-overlay anim-fade"
            role="dialog"
            aria-modal="true"
            aria-label={t("checkins.evidenceAlt")}
            onClick={() => setOpen(false)}
          >
            {/* top-right close, independent of the image */}
            <button
              type="button"
              aria-label={t("common.close")}
              onClick={() => setOpen(false)}
              className="id-capture-preview-close"
            >
              ✕
            </button>
            {/* clicking the image itself must not close */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={`/api/media-source?ref=${ref}`}
              alt={t("checkins.evidenceAlt")}
              className="id-capture-preview-image"
              onClick={(e) => e.stopPropagation()}
            />
            <p className="id-capture-preview-caption">{caption}</p>
          </div>,
          document.body,
        )}
    </>
  );
}
