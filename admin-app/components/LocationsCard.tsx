"use client";

import { Clock, MapPin } from "lucide-react";
import MapView from "./MapView";
import { fmtCoord, type GeoPoint } from "@/lib/data";
import { useAdminI18n } from "@/components/AdminI18nProvider";

/**
 * One start/end entry. `point` is null when the task ended without a
 * location of its own (stopped by the Superadmin): the end time is still
 * shown, followed by `note` in place of coordinates.
 */
function LocationRow({
  color,
  title,
  point,
  time,
  note,
}: {
  color: string;
  title: string;
  point: GeoPoint | null;
  time?: string;
  note?: string;
}) {
  const { t } = useAdminI18n();
  return (
    <div className="flex gap-[12px]">
      {/* Vertical connector */}
      <div className="flex flex-col items-center pt-[3px]">
        <span className={`h-[14px] w-[14px] rounded-full border-[3px] ${color}`} />
        <span className="mt-1 w-[2px] flex-1 rounded-full bg-[#E2E4EE]" />
      </div>
      <div className="pb-[14px]">
        <p className="text-[16px] font-bold text-charcoal">{title}</p>
        {point ? (
          <>
            <p className="mt-[4px] flex items-center gap-[6px] text-[15px] text-charcoal/75">
              <MapPin className="h-[15px] w-[15px] text-charcoal/55" strokeWidth={2} />
              <bdi className="ltr-isolate">{fmtCoord(point)}</bdi>
            </p>
            <p className="mt-[2px] flex items-center gap-[6px] text-[15px] text-charcoal/75">
              <Clock className="h-[15px] w-[15px] text-charcoal/55" strokeWidth={2} />
              <bdi className="ltr-isolate">{point.time}</bdi>
            </p>
          </>
        ) : (
          <>
            {time && (
              <p className="mt-[4px] flex items-center gap-[6px] text-[15px] text-charcoal/75">
                <Clock className="h-[15px] w-[15px] text-charcoal/55" strokeWidth={2} />
                {time}
              </p>
            )}
            <p className="mt-[2px] text-[15px] text-charcoal/55">{note ?? t("common.notRecorded")}</p>
          </>
        )}
      </div>
    </div>
  );
}

/** Locations card: start/end coordinates with times + route map. */
export default function LocationsCard({
  start,
  end,
  endTime,
  endNote,
}: {
  start: GeoPoint;
  /** null: the task ended without an end location (stopped by the Superadmin). */
  end: GeoPoint | null;
  /** Clock time the task ended, shown when there is no end location. */
  endTime?: string;
  /** Why there is no end location. */
  endNote?: string;
}) {
  const { t } = useAdminI18n();
  return (
    <div className="rounded-[20px] border border-[#E7E9F1] bg-white p-[18px] shadow-[0_2px_10px_rgba(20,26,46,0.05)]">
      <div className="flex items-center gap-[10px]">
        <MapPin className="h-[22px] w-[22px] text-charcoal" strokeWidth={2} />
        <h2 className="text-[20px] font-bold text-charcoal">{t("checkins.locations")}</h2>
      </div>

      <div className="mt-[12px] flex flex-col gap-[14px] xl:flex-row">
        <div className="min-w-[220px] flex-1">
          <LocationRow color="border-[#1FA33A] bg-white" title={t("checkins.startLocation")} point={start} />
          <LocationRow
            color="border-[#E5231B] bg-white"
            title={t("checkins.endLocation")}
            point={end}
            time={endTime}
            note={endNote}
          />
        </div>
        <div className="h-[180px] w-full shrink-0 xl:h-auto xl:w-[210px]">
          <MapView start={start} end={end} height={186} />
        </div>
      </div>
    </div>
  );
}
