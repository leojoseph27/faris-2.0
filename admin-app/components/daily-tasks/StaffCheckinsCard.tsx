"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { MapPin, UserCheck, UserRound, ZoomIn } from "lucide-react";
import { Card, DataTable, Notice, Spinner, type Column } from "@/components/super/SuperUI";
import {
  CHECKIN_KEY,
  dayLabel,
  fetchAddress,
  kuwaitClock,
  kuwaitDay,
  type CheckinRecord,
  type StaffCheckin,
} from "@/lib/tickets";
import { useAdminI18n } from "@/components/AdminI18nProvider";
import { Tooltip } from "@/components/Tooltip";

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
  /** Position in the table, from 1. */
  n: number;
}

/** A check-in still open (never given an exit time) whose session has run out has no known exit. */
function exitUnknown(record: CheckinRecord): boolean {
  return !record.signedOutAt && new Date(record.expiresAt).getTime() <= Date.now();
}

/**
 * Every check-in of every member as its own row. An older server that only
 * returns the latest check-in still works: that one record is shown.
 */
function toRows(staff: StaffCheckin[]): Row[] {
  return staff
    .flatMap((member): Omit<Row, "n">[] => {
    const records: CheckinRecord[] =
      member.checkins ??
      (member.checkin
        ? [{ ...member.checkin, verificationId: member.checkin.verificationId ?? null, hasCapture: member.checkin.verificationId != null }]
        : []);
    if (records.length === 0) return [{ key: `u${member.userId}`, member, record: null, latest: true }];
    return records.map((record, i) => ({ key: `c${record.id}`, member, record, latest: i === 0 }));
  })
    // Newest check-in first, across all members, by the check-in's own timestamp.
    // Members without a check-in follow, in the order the server gave (by name).
    .sort((a, b) => {
      if (!a.record || !b.record) return a.record ? -1 : b.record ? 1 : 0;
      return Date.parse(b.record.checkedInAt) - Date.parse(a.record.checkedInAt) || b.record.id - a.record.id;
    })
    .map((row, i) => ({ ...row, n: i + 1 }));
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

  const recordCount = rows.filter((r) => r.record).length;
  const notCheckedIn = rows.length - recordCount;
  const subtitle =
    (recordCount === 0
      ? t("checkins.recordsNone", { day: dayText })
      : recordCount === 1
        ? t("checkins.recordsOne", { day: dayText })
        : t("checkins.recordsMany", { day: dayText, count: recordCount })) +
    (notCheckedIn > 0 ? t("checkins.recordsNotIn", { count: notCheckedIn }) : "");

  const columns: Column<Row>[] = [
    {
      key: "n",
      header: t("checkins.numberHeader"),
      width: "40px",
      render: ({ n }) => (
        <span className="flex h-[26px] w-[26px] items-center justify-center rounded-full bg-[#ECEEF6] text-[12.5px] font-bold tabular-nums text-charcoal/70">
          {n}
        </span>
      ),
    },
    {
      key: "name",
      header: t("checkins.colStaffMember"),
      width: "minmax(150px, 1.3fr)",
      render: ({ member: s }) => (
        <span className="block min-w-0">
          <span dir="auto" className="block truncate text-start text-[15px] font-bold text-[#14182E]">{s.name}</span>
          {showDepartment && s.departmentName && (
            <span className="block truncate text-[13px] text-charcoal/55">{s.departmentName}</span>
          )}
        </span>
      ),
    },
    {
      key: "evidence",
      header: t("checkins.evidenceHeader"),
      width: "104px",
      render: (row) => <IdCaptureThumb row={row} />,
    },
    {
      key: "in",
      header: t("checkins.colCheckIn"),
      width: "96px",
      render: ({ record }) => (record ? <span className="font-medium tabular-nums">{kuwaitClock(record.checkedInAt)}</span> : "—"),
    },
    {
      key: "out",
      header: t("checkins.colCheckOut"),
      width: "136px",
      // Only a recorded exit is shown; a check-in that is still open has none, and none is made up.
      render: ({ record }) => {
        if (!record?.signedOutAt) return <span className="text-charcoal/40">—</span>;
        return (
          <>
            <span className="font-medium tabular-nums">{kuwaitClock(record.signedOutAt)}</span>
            {REASON_KEY[record.signoutReason ?? ""] && (
              <span className="block text-[12px] text-charcoal/50">{t(REASON_KEY[record.signoutReason ?? ""])}</span>
            )}
          </>
        );
      },
    },
    {
      key: "status",
      header: t("common.status"),
      width: "132px",
      render: (row) => {
        const base = "inline-flex items-center gap-[7px] whitespace-nowrap rounded-full px-[12px] py-[4px] text-[13px] font-semibold";
        const record = row.record;
        let tone = "bg-[#FDEBC8] text-[#B45309]";
        let label = t(CHECKIN_KEY.not_checked_in);
        let state: string = "not_checked_in";
        let dot = false;
        if (record?.signedOutAt) {
          tone = "bg-[#EEF0F6] text-charcoal/70";
          label = t("checkins.statusSignedOut");
          state = "signed_out";
        } else if (record && exitUnknown(record)) {
          tone = "bg-[#EEF0F6] text-charcoal/60";
          label = t("checkins.statusExitNotRecorded");
          state = "exit_not_recorded";
        } else if (record) {
          tone = "bg-[#DDF5E5] text-[#15803D]";
          label = t("checkins.statusInProgress");
          state = "checked_in";
          dot = true;
        }
        return (
          <span data-testid={`checkin-status-${rowId(row)}`} data-status={state} className={`${base} ${tone}`}>
            {dot && <span aria-hidden="true" className="h-[8px] w-[8px] rounded-full bg-[#22A55B]" />}
            {label}
          </span>
        );
      },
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
            className="flex items-start gap-[7px]"
          >
            <MapPin aria-hidden="true" className="mt-[2px] h-[16px] w-[16px] shrink-0 text-charcoal/45" strokeWidth={2} />
            <span className="block min-w-0">
            {address?.text ? (
              <>
                {/* Two lines at most; the whole address is the tooltip. */}
                <span className="line-clamp-2 break-words text-[13.5px] leading-[1.3] text-charcoal">{address.text}</span>
                <span className="block text-[12px] text-charcoal/45">{coordinates}</span>
              </>
            ) : (
              <>
                <span className="block text-charcoal/70">{coordinates}</span>
                {address?.pending && (
                  <span className="block text-[12px] text-charcoal/45">{t("checkins.lookingUpAddress").replace(/^\s*[—–-]\s*/, "")}</span>
                )}
              </>
            )}
            </span>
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
          <span className="flex flex-col gap-[5px]" data-testid={`checkin-tasks-${s.userId}`}>
            <span className="flex flex-wrap items-center gap-x-[8px]">
              <span className="font-bold text-charcoal">{t("tasks.completedOfTotal", { completed, total })}</span>
              {inProgress > 0 && <span className="text-[13px] font-semibold text-accent">{t("checkins.oneRunning")}</span>}
            </span>
            <span className="flex flex-wrap items-center gap-[5px]">
              {seqs.slice(0, 3).map((seq) => (
                <span
                  key={seq}
                  title={t("tasks.taskNumberLabel", { seq })}
                  className="rounded-full bg-[#EEF0F6] px-[8px] py-[1px] text-[12px] font-bold text-charcoal/70"
                >
                  #{seq}
                </span>
              ))}
              {seqs.length > 3 && (
                <span className="text-[12px] font-semibold text-charcoal/50" title={seqs.slice(3).map((q) => `#${q}`).join(", ")}>
                  {t("checkins.moreTasks", { count: seqs.length - 3 })}
                </span>
              )}
            </span>
          </span>
        );
      },
    },
  ];

  return (
    <Card
      icon={<UserCheck className="h-[24px] w-[24px]" strokeWidth={2.1} />}
      title={t("checkins.staffCheckinsTitle")}
      subtitle={subtitle}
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
            scrollRows={5}
            rowHeight={72}
            headHeight={44}
            headClassName="bg-[#EFEDFB] text-[13.5px] font-bold text-[#1B1F4B]"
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
/* ID Capture: one thumbnail per check-in record + larger preview       */
/* ------------------------------------------------------------------ */

/**
 * The picture of ONE check-in record, in its own row: loaded from that
 * check-in's own verification (never the member's latest, never another
 * record's), through the same authorised media route as before. Without a
 * saved capture - or when the file cannot be loaded - the cell says
 * "Unavailable". Clicking a thumbnail opens the larger preview.
 */
function IdCaptureThumb({ row }: { row: Row }) {
  const { t } = useAdminI18n();
  const [open, setOpen] = useState(false);
  const [broken, setBroken] = useState(false);
  const { record, member } = row;
  if (!record) return <span className="text-charcoal/30">—</span>;
  const when = `${dayLabel(kuwaitDay(record.checkedInAt))}, ${kuwaitClock(record.checkedInAt)}`;
  const available = record.hasCapture && record.verificationId != null && !broken;
  if (!available) {
    return (
      <span
        data-testid={`id-capture-${record.id}`}
        data-available="false"
        className="flex h-[48px] w-[66px] flex-col items-center justify-center gap-[1px] px-[2px] rounded-[10px] border border-dashed border-[#CDD1E0] bg-[#F3F4F9] text-charcoal/50"
      >
        <UserRound className="h-[16px] w-[16px]" strokeWidth={2} aria-hidden="true" />
        <span className="text-[10.5px] font-semibold leading-tight">{t("checkins.unavailable")}</span>
      </span>
    );
  }
  return (
    <>
      <Tooltip label={t("checkins.viewIdCapture")}>
        <button
          type="button"
          data-testid={`id-capture-${record.id}`}
          data-available="true"
          aria-label={t("checkins.captureThumbAria", { name: member.name, time: when })}
          onClick={() => setOpen(true)}
          className="group relative block h-[48px] w-[66px] overflow-hidden rounded-[9px] border border-[var(--g-hairline)] bg-[#E9ECF6] transition hover:ring-2 hover:ring-accent/45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={`/api/media-source?ref=v${record.verificationId}`}
            alt=""
            loading="lazy"
            decoding="async"
            data-testid={`id-capture-thumb-${record.id}`}
            className="h-full w-full object-cover object-[center_25%]"
            onError={() => setBroken(true)}
          />
          <span
            aria-hidden="true"
            data-testid={`id-capture-zoom-${record.id}`}
            className="absolute bottom-[3px] end-[3px] flex h-[19px] w-[19px] items-center justify-center rounded-[6px] bg-[#14182E]/80 text-white shadow-sm"
          >
            <ZoomIn className="h-[12px] w-[12px]" strokeWidth={2.4} />
          </span>
        </button>
      </Tooltip>
      {open && (
        <IdCaptureViewer name={member.name} record={record} when={when} available onClose={() => setOpen(false)} />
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
          <Tooltip label={t("common.close")}>
            <button
              ref={closeRef}
              type="button"
              aria-label={t("common.close")}
              onClick={onClose}
              className="id-capture-viewer-close"
            >
              ✕
            </button>
          </Tooltip>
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
