"use client";

import { useState } from "react";
import { MapPin, Phone } from "lucide-react";
import { useI18n } from "./I18nProvider";
import CallConfirmDialog from "./CallConfirmDialog";
import { hasPlace, isDialablePhone, mapsUrl } from "@/lib/ticketActions";
import { Tooltip } from "@/components/Tooltip";

/** The structured details of an assigned task, as the session API returns them. */
export interface TicketDetailsData {
  /** The Issue (stored as the ticket description). */
  description: string;
  area?: string | null;
  street?: string | null;
  building?: string | null;
  floor?: string | null;
  apartment?: string | null;
  callerName?: string | null;
  callerPhone?: string | null;
}

/**
 * The compact form for the task list: the Issue and, when the task has them,
 * where it is. Tasks assigned before the details existed show the Issue alone.
 */
export function TicketSummary({ ticket, muted }: { ticket: TicketDetailsData; muted?: boolean }) {
  const { t } = useI18n();
  const where = [
    ticket.area && `${t("areaLabel")}: ${ticket.area}`,
    ticket.street && `${t("streetLabel")}: ${ticket.street}`,
    ticket.building && `${t("buildingLabel")}: ${ticket.building}`,
    ticket.floor && `${t("floorLabel")}: ${ticket.floor}`,
    ticket.apartment && `${t("apartmentLabel")}: ${ticket.apartment}`,
  ].filter(Boolean) as string[];
  return (
    <>
      <p
        dir="auto"
        className={`mt-[8px] line-clamp-2 break-words text-[15px] font-medium leading-[1.45] ${
          muted ? "text-charcoal/65" : "text-charcoal/85"
        }`}
        data-testid="ticket-issue-summary"
      >
        {ticket.description}
      </p>
      {where.length > 0 && (
        <p
          dir="auto"
          className="mt-[4px] line-clamp-2 break-words text-[13px] font-semibold leading-snug text-charcoal/55"
          data-testid="ticket-where-summary"
        >
          {where.join(" · ")}
        </p>
      )}
    </>
  );
}

function Detail({
  label,
  testId,
  freeText,
  children,
}: {
  label: string;
  testId: string;
  /** The Issue is free text: it takes the direction of its own writing. */
  freeText?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="min-w-0" data-testid={testId}>
      <dt className="text-[11.5px] font-bold uppercase tracking-[0.04em] text-charcoal/50">{label}</dt>
      {/* A short value sits at the page's reading edge (like its label) whatever it is written in; bdi keeps its own letters in order. */}
      <dd dir={freeText ? "auto" : undefined} className="mt-[2px] break-words text-[15px] font-semibold leading-snug text-charcoal">
        {freeText ? children : <bdi>{children}</bdi>}
      </dd>
    </div>
  );
}

const ROUND_BTN =
  "grid h-[44px] w-[44px] shrink-0 place-items-center rounded-full bg-[#029220] text-white shadow-[0_6px_14px_rgba(2,146,32,0.3)] transition active:scale-95";

/**
 * The full form for the selected task: Issue, Area, Street, Building, Floor,
 * Apartment, Caller Name and Caller Phone, each under its own translated
 * label, with the map pin (Google Maps) and the phone button (call after a
 * confirmation). A detail a task does not have (assigned before the details
 * existed) is simply not shown; the Issue is always there.
 */
export function TicketFullDetails({ ticket }: { ticket: TicketDetailsData }) {
  const { t } = useI18n();
  const [confirming, setConfirming] = useState(false);
  const [notice, setNotice] = useState<{ key: "mapNoLocation" | "callNoPhone" | "callInvalidPhone"; for: "map" | "call" } | null>(null);

  const showPlace = hasPlace(ticket) || Boolean(ticket.floor || ticket.apartment);
  const structured = showPlace || Boolean(ticket.callerName || ticket.callerPhone);
  const showCaller = structured;
  const url = mapsUrl(ticket);
  const phone = (ticket.callerPhone ?? "").trim();
  const phoneOk = isDialablePhone(phone);

  const onCall = () => {
    if (!phone) return setNotice({ key: "callNoPhone", for: "call" });
    if (!phoneOk) return setNotice({ key: "callInvalidPhone", for: "call" });
    setNotice(null);
    setConfirming(true);
  };

  return (
    <dl className="mt-[10px] flex flex-col gap-[12px]" data-testid="ticket-full-details">
      <Detail label={t("issueLabel")} testId="detail-issue" freeText>
        <span className="block whitespace-pre-line font-medium leading-relaxed text-charcoal/85">
          {ticket.description}
        </span>
      </Detail>

      {showPlace && (
        <div className="border-t border-[#EEF0F6] pt-[12px]">
          <div className="grid grid-cols-[1fr_auto] items-start gap-[10px]">
            <div className="grid min-w-0 grid-cols-2 gap-x-[12px] gap-y-[10px]">
              {ticket.area && (
                <Detail label={t("areaLabel")} testId="detail-area">
                  {ticket.area}
                </Detail>
              )}
              {ticket.street && (
                <Detail label={t("streetLabel")} testId="detail-street">
                  {ticket.street}
                </Detail>
              )}
              {ticket.building && (
                <div className="col-span-2">
                  <Detail label={t("buildingLabel")} testId="detail-building">
                    {ticket.building}
                  </Detail>
                </div>
              )}
              {ticket.floor && (
                <Detail label={t("floorLabel")} testId="detail-floor">
                  {ticket.floor}
                </Detail>
              )}
              {ticket.apartment && (
                <Detail label={t("apartmentLabel")} testId="detail-apartment">
                  {ticket.apartment}
                </Detail>
              )}
            </div>
            {url ? (
              <Tooltip label={t("openMap")}>
                <a
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={t("openMap")}
                  data-testid="detail-map"
                  className={ROUND_BTN}
                >
                  <MapPin className="h-[20px] w-[20px]" aria-hidden="true" />
                </a>
              </Tooltip>
            ) : (
              <Tooltip label={t("openMap")}>
                <button
                  type="button"
                  aria-label={t("openMap")}
                  data-testid="detail-map"
                  onClick={() => setNotice({ key: "mapNoLocation", for: "map" })}
                  className={`${ROUND_BTN} !bg-[#9AA3B2] !shadow-none`}
                >
                  <MapPin className="h-[20px] w-[20px]" aria-hidden="true" />
                </button>
              </Tooltip>
            )}
          </div>
          {notice?.for === "map" && (
            <p role="alert" data-testid="detail-map-notice" dir="auto" className="mt-[8px] rounded-[12px] bg-[#FFF4DD] px-[12px] py-[8px] text-[13.5px] font-semibold leading-snug text-[#8A5A00]">
              {t(notice.key)}
            </p>
          )}
        </div>
      )}

      {showCaller && (
        <div className="border-t border-[#EEF0F6] pt-[12px]">
          <div className="grid grid-cols-[1fr_auto] items-end gap-[10px]">
            <div className="flex min-w-0 flex-col gap-[10px]">
              {ticket.callerName && (
                <Detail label={t("callerNameLabel")} testId="detail-caller-name">
                  {ticket.callerName}
                </Detail>
              )}
              <Detail label={t("callerPhoneLabel")} testId="detail-caller-phone">
                {phone ? (
                  <bdi dir="ltr" className="tabular-nums">
                    {phone}
                  </bdi>
                ) : (
                  <span className="text-[14px] font-semibold text-[#8A5A00]">{t("callNoPhone")}</span>
                )}
              </Detail>
            </div>
            <Tooltip label={t("callCaller")}>
              <button
                type="button"
                aria-label={`${t("callCaller")}${phone ? `: ${phone}` : ""}`}
                data-testid="detail-call"
                onClick={onCall}
                className={`${ROUND_BTN} ${phoneOk ? "" : "!bg-[#9AA3B2] !shadow-none"}`}
              >
                <Phone className="h-[20px] w-[20px]" aria-hidden="true" />
              </button>
            </Tooltip>
          </div>
          {notice?.for === "call" && (
            <p role="alert" data-testid="detail-call-notice" dir="auto" className="mt-[8px] rounded-[12px] bg-[#FFF4DD] px-[12px] py-[8px] text-[13.5px] font-semibold leading-snug text-[#8A5A00]">
              {t(notice.key)}
            </p>
          )}
        </div>
      )}

      {confirming && phoneOk && <CallConfirmDialog phone={phone} onClose={() => setConfirming(false)} />}
    </dl>
  );
}
