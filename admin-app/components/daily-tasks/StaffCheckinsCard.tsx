"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { UserCheck } from "lucide-react";
import { Card, DataTable, Initials, Notice, Spinner, type Column } from "@/components/super/SuperUI";
import {
  CHECKIN_KEY,
  dayLabel,
  fetchAddress,
  kuwaitClock,
  kuwaitDay,
  type CheckinRecord,
  type CheckinStatus,
  type StaffCheckin,
} from "@/lib/tickets";
import { useAdminI18n } from "@/components/AdminI18nProvider";

type BadgeTone = "neutral" | "success" | "error" | "info" | "warning";
const TONE: Record<CheckinStatus, BadgeTone> = {
  checked_in: "success",
  signed_out: "neutral",
  not_checked_in: "warning",
};

type Address = { pending: boolean; text: string | null };

/** One table row = one check-in record of one member (or the member's "not checked in" line). */
interface Row {
  /** Unique per row. */
  key: string;
  member: StaffCheckin;
  /** null = the member has no check-in for the day. */
  record: CheckinRecord | null;
  /** The member's newest record: keeps the member-level cells (tasks) and test ids. */
  latest: boolean;
}

function statusOf(row: Row): CheckinStatus {
  return row.record ? (row.record.signedOutAt ? "signed_out" : "checked_in") : "not_checked_in";
}

/**
 * Every check-in of every member as its own row. An older server that only
 * returns the latest check-in still works: that one record is shown.
 */
function toRows(staff: StaffCheckin[]): Row[] {
  return staff.flatMap((member): Row[] => {
    const records: CheckinRecord[] =
      member.checkins ??
      (member.checkin
        ? [{ ...member.checkin, verificationId: member.checkin.verificationId ?? null, hasCapture: member.checkin.verificationId != null }]
        : []);
    if (records.length === 0) return [{ key: `u${member.userId}`, member, record: null, latest: true }];
    return records.map((record, i) => ({ key: `c${record.id}`, member, record, latest: i === 0 }));
  });
}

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
  const rows = toRows(staff);

  useEffect(() => {
    setAddresses({});
    const queue = toRows(staff).filter((row) => row.record?.location != null);
    let stopped = false;
    void (async () => {
      for (const row of queue) {
        if (stopped) return;
        const id = row.record!.id;
        const location = row.record!.location!;
        setAddresses((all) => ({ ...all, [id]: { pending: true, text: null } }));
        let text: string | null = null;
        try {
          text = (await fetchAddress(location.lat, location.lng)).address;
        } catch {
          text = null; // the coordinates stay on screen
        }
        if (stopped) return;
        setAddresses((all) => ({ ...all, [id]: { pending: false, text } }));
        await new Promise((resolve) => setTimeout(resolve, 1100));
      }
    })();
    return () => {
      stopped = true;
    };
  }, [staff]);

  const checkedIn = staff.filter((s) => s.status === "checked_in").length;

  const columns: Column<Row>[] = [
    {
      key: "name",
      header: t("common.staffMember"),
      width: "minmax(190px, 1.6fr)",
      render: ({ member: s }) => (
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
      render: (row) => {
        const status = statusOf(row);
        return (
          <span
            data-testid={`checkin-status-${rowId(row)}`}
            data-status={status}
            className={`inline-flex items-center gap-[6px] rounded-full px-[11px] py-[4px] text-[13px] font-semibold ${
              status === "checked_in"
                ? "bg-[#DDF5E5] text-[#15803D]"
                : status === "signed_out"
                  ? "bg-[#EEF0F6] text-charcoal/70"
                  : "bg-[#FDEBC8] text-[#B45309]"
            }`}
          >
            {t(CHECKIN_KEY[status])}
          </span>
        );
      },
    },
    {
      key: "evidence",
      header: t("checkins.evidenceHeader"),
      width: "110px",
      render: (row) => <IdCaptureButton row={row} />,
    },
    {
      key: "in",
      header: t("statuses.checkedIn"),
      width: "150px",
      render: ({ record }) => (record ? kuwaitClock(record.checkedInAt) : "—"),
    },
    {
      key: "out",
      header: t("statuses.signedOut"),
      width: "170px",
      render: ({ record }) =>
        record?.signedOutAt ? (
          <>
            {kuwaitClock(record.signedOutAt)}
            {REASON_KEY[record.signoutReason ?? ""] && (
              <span className="block text-[12px] text-charcoal/50">{t(REASON_KEY[record.signoutReason ?? ""])}</span>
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
      render: (row) => {
        const location = row.record?.location;
        if (!row.record || !location) return <span className="text-charcoal/45">—</span>;
        const address = addresses[row.record.id];
        const coordinates = `${location.lat.toFixed(4)}, ${location.lng.toFixed(4)}`;
        return (
          <span
            data-testid={`checkin-location-${rowId(row)}`}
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
      render: ({ member: s, latest }) => {
        // The day's tickets belong to the member, not to one check-in: shown once, on the newest row.
        if (!latest) return <span className="text-charcoal/30">—</span>;
        const { total, completed, inProgress, seqs } = s.tasks;
        if (total === 0) return <span className="text-charcoal/45">{t("checkins.noTasksAssigned")}</span>;
        return (
          <span className="flex flex-wrap items-center gap-[6px]" data-testid={`checkin-tasks-${s.userId}`}>
            <span className="font-bold text-charcoal">
              {t("tasks.completedOfTotal", { completed, total })}
            </span>
            {inProgress > 0 && <span className="text-[13px] font-semibold text-accent">{t("checkins.oneRunning")}</span>}
            {seqs.slice(0, 4).map((seq) => (
              <span
                key={seq}
                title={t("tasks.taskNumberLabel", { seq })}
                className="rounded-full bg-[#EEF0F6] px-[8px] py-[2px] text-[12px] font-bold text-charcoal/70"
              >
                #{seq}
              </span>
            ))}
            {seqs.length > 4 && (
              <span className="text-[12px] font-semibold text-charcoal/50" title={seqs.slice(4).map((q) => `#${q}`).join(", ")}>
                {t("checkins.moreTasks", { count: seqs.length - 4 })}
              </span>
            )}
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
          <DataTable
            columns={columns}
            rows={rows}
            rowKey={(row) => row.key}
            empty={t("staff.noStaffInScope")}
            scrollRows={6}
            scrollLabel={t("common.scrollableList")}
          />
        </div>
      )}
    </Card>
  );
}


/** Test id suffix: the member's newest row keeps the plain user id, older rows add the record id. */
function rowId(row: Row): string {
  return row.latest || !row.record ? String(row.member.userId) : `${row.member.userId}-${row.record.id}`;
}

/* ------------------------------------------------------------------ */
/* ID Capture: one button per check-in record + viewer                  */
/* ------------------------------------------------------------------ */

/**
 * The button of ONE check-in record. It opens the capture of exactly that
 * check-in (its own verification), never the member's latest or another
 * record's. A record without a capture still has the button; the viewer
 * then says that nothing was saved.
 */
function IdCaptureButton({ row }: { row: Row }) {
  const { t } = useAdminI18n();
  const [open, setOpen] = useState(false);
  const { record, member } = row;
  if (!record) return <span className="text-charcoal/30">—</span>;
  const when = `${dayLabel(kuwaitDay(record.checkedInAt))}, ${kuwaitClock(record.checkedInAt)}`;
  const available = record.hasCapture && record.verificationId != null;
  return (
    <>
      <button
        type="button"
        data-testid={`id-capture-${record.id}`}
        data-available={available ? "true" : "false"}
        aria-label={t(available ? "checkins.idCaptureOpenFor" : "checkins.idCaptureNoneFor", { name: member.name, time: when })}
        onClick={() => setOpen(true)}
        className={`inline-flex min-h-[44px] items-center justify-center rounded-full border px-[14px] text-[13px] font-semibold transition md:min-h-[34px] ${
          available
            ? "border-[#CFC6F5] bg-[#F1EEFC] text-[#4A31B8] hover:bg-[#E7E1FA]"
            : "border-[var(--g-hairline)] bg-[#F4F5F9] text-charcoal/45 hover:bg-[#ECEEF5]"
        }`}
      >
        {t("checkins.idCaptureButton")}
      </button>
      {open && (
        <IdCaptureViewer
          name={member.name}
          record={record}
          when={when}
          available={available}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

/** Large view of one check-in's capture: portal, Escape / backdrop / Close, page scroll locked while open. */
function IdCaptureViewer({
  name,
  record,
  when,
  available,
  onClose,
}: {
  name: string;
  record: CheckinRecord;
  when: string;
  available: boolean;
  onClose: () => void;
}) {
  const { t } = useAdminI18n();
  const [broken, setBroken] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  const showImage = available && !broken;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    const prevOverflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = "hidden";
    closeRef.current?.focus();
    return () => {
      window.removeEventListener("keydown", onKey);
      document.documentElement.style.overflow = prevOverflow;
    };
  }, [onClose]);

  return createPortal(
    <div
      className="id-capture-viewer-overlay anim-fade"
      role="dialog"
      aria-modal="true"
      aria-label={t("checkins.idCaptureTitle")}
      data-testid="id-capture-viewer"
      onClick={onClose}
    >
      <div className="id-capture-viewer" onClick={(e) => e.stopPropagation()}>
        <div className="id-capture-viewer-head">
          <h3 className="text-[18px] font-bold text-charcoal">{t("checkins.idCaptureTitle")}</h3>
          <button
            ref={closeRef}
            type="button"
            aria-label={t("common.close")}
            onClick={onClose}
            className="id-capture-viewer-close"
          >
            ✕
          </button>
        </div>
        <dl className="id-capture-viewer-meta text-[14px]">
          <div>
            <dt className="text-[12px] font-semibold uppercase tracking-[0.04em] text-charcoal/50">{t("checkins.captureStaffLabel")}</dt>
            <dd className="font-bold text-charcoal">{name}</dd>
          </div>
          <div>
            <dt className="text-[12px] font-semibold uppercase tracking-[0.04em] text-charcoal/50">{t("checkins.captureDateTimeLabel")}</dt>
            <dd className="font-bold text-charcoal" data-testid="id-capture-when">{when}</dd>
          </div>
          <div>
            <dt className="text-[12px] font-semibold uppercase tracking-[0.04em] text-charcoal/50">{t("checkins.captureTypeLabel")}</dt>
            <dd className="font-bold text-charcoal" data-testid="id-capture-type">{t("checkins.captureTypeCheckIn")}</dd>
          </div>
        </dl>
        <div className="id-capture-viewer-stage">
          {showImage ? (
            <>
              {!loaded && <span className="text-[14px] text-white/70">{t("common.loading")}</span>}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={`/api/media-source?ref=v${record.verificationId}`}
                alt={`${t("checkins.evidenceAlt")} — ${name}, ${when}`}
                className="id-capture-viewer-image"
                data-testid="id-capture-image"
                style={loaded ? undefined : { position: "absolute", opacity: 0, pointerEvents: "none" }}
                onLoad={() => setLoaded(true)}
                onError={() => setBroken(true)}
              />
            </>
          ) : (
            <div className="px-[20px] py-[28px] text-center text-white" data-testid="id-capture-unavailable">
              <p className="text-[16px] font-bold">{t("checkins.captureUnavailableTitle")}</p>
              <p className="mt-[4px] text-[14px] text-white/75">{t("checkins.captureUnavailableBody")}</p>
            </div>
          )}
        </div>
        <div className="id-capture-viewer-foot">
          <button type="button" onClick={onClose} className="btn btn-md btn-secondary min-h-[44px]">
            {t("common.close")}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
