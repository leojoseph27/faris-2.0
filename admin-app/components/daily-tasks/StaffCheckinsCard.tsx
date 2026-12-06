"use client";

import { useEffect, useState } from "react";
import { UserCheck } from "lucide-react";
import { Card, DataTable, Initials, Notice, Spinner, type Column } from "@/components/super/SuperUI";
import { CHECKIN_LABEL, fetchAddress, kuwaitClock, type CheckinStatus, type StaffCheckin } from "@/lib/tickets";

type BadgeTone = "neutral" | "success" | "error" | "info" | "warning";
const TONE: Record<CheckinStatus, BadgeTone> = {
  checked_in: "success",
  signed_out: "neutral",
  not_checked_in: "warning",
};

type Address = { pending: boolean; text: string | null };

/** Why a session that was not signed out by the member itself ended. */
const REASON_LABEL: Record<string, string> = {
  account_switch: "another account on the device",
  reauthenticated: "checked in again",
  session_expired: "session expired",
  account_removed: "account removed",
  department_archived: "department deleted",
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
      header: "Staff member",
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
      header: "Status",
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
          {CHECKIN_LABEL[s.status]}
        </span>
      ),
    },
    {
      key: "in",
      header: "Checked in",
      width: "150px",
      render: (s) => (s.checkin ? kuwaitClock(s.checkin.checkedInAt) : "—"),
    },
    {
      key: "out",
      header: "Signed out",
      width: "170px",
      render: (s) =>
        s.checkin?.signedOutAt ? (
          <>
            {kuwaitClock(s.checkin.signedOutAt)}
            {REASON_LABEL[s.checkin.signoutReason ?? ""] && (
              <span className="block text-[12px] text-charcoal/50">{REASON_LABEL[s.checkin.signoutReason ?? ""]}</span>
            )}
          </>
        ) : (
          "—"
        ),
    },
    {
      key: "location",
      header: "Location",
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
                {address?.pending ? " — looking up the address…" : ""}
              </span>
            )}
          </span>
        );
      },
    },
    {
      key: "tasks",
      header: "Assigned tasks",
      width: "1.4fr",
      render: (s) => {
        const { total, completed, inProgress, seqs } = s.tasks;
        if (total === 0) return <span className="text-charcoal/45">No tasks assigned</span>;
        return (
          <span className="flex flex-wrap items-center gap-[6px]" data-testid={`checkin-tasks-${s.userId}`}>
            <span className="font-bold text-charcoal">
              {completed} of {total} done
            </span>
            {inProgress > 0 && <span className="text-[13px] font-semibold text-accent">1 running</span>}
            {seqs.map((seq) => (
              <span
                key={seq}
                title={`Task #${seq}`}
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
      title="Staff check-ins"
      subtitle={`${dayText} · ${checkedIn} of ${staff.length} checked in`}
      className="mt-[18px]"
    >
      {state === "loading" ? (
        <Spinner label="Loading check-ins…" />
      ) : state === "error" ? (
        <div className="flex flex-col items-center gap-[12px] py-8" data-testid="checkins-error">
          <Notice tone="error">{error ?? "Could not load the check-ins."}</Notice>
          <button
            type="button"
            onClick={onRetry}
            className="h-[42px] rounded-[12px] border border-[#D8DCE8] bg-white px-[16px] text-[14px] font-bold text-charcoal transition hover:bg-[#F7F8FC]"
          >
            Retry
          </button>
        </div>
      ) : (
        <div data-testid="checkins-card">
          <DataTable columns={columns} rows={staff} rowKey={(s) => s.userId} empty="There is no active staff member in this scope." />
        </div>
      )}
    </Card>
  );
}
